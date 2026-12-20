/* DataPulseLy business module: local-first CSV analysis + BYOK AI insights.
   Flow: import a CSV (file or paste) -> local column summaries (numeric min/max/average, category
   counts, missing values) + quick charts -> optional AI insights in plain language.
   Free: unlimited local analysis, up to ~20 AI generations per month (soft limit).
   Pro: unlimited AI + export of the analysis. DataPulseLy is a local analysis tool; insights are
   informational only and are not investment, financial, tax, legal, or professional advice or
   certification. v1 excludes database connections, ETL pipelines, cloud data sources and a
   mobile native app. */

export const MODULE = {
  id: 'datapulsely',
  title: 'Data',
  order: 70,
  async init(ctx) {
    const api = makeDatapulsely(ctx.config, ctx);
    ctx.datapulsely = api;
    return api;
  },
  render(el) { el.__api.render(el); }
};

export function makeDatapulsely(config, ctx) {
  const aiLimit = (ctx && ctx.limit) || null;
  const maxAI = (aiLimit && aiLimit.max) || 20;
  const isPro = () => Boolean(ctx && ctx.pro && ctx.pro.isPro && ctx.pro.isPro());
  const CAPTION = 'Insights are informational only and are not investment, financial, or professional advice. Decisions are your own responsibility.';
  const SCOPE = 'DataPulseLy analyzes the CSV you import and gives AI insights. It is not investment, financial, tax, legal, or professional advice or certification, and marked anomalies are flags, not audits.';
  const MAX_ROWS = 5000;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /* ---------- CSV parsing + summaries (fully local, no key needed) ---------- */
  function parseCsv(text) {
    const src = String(text || '').replace(/\r\n?/g, '\n').trim();
    if (!src) return { ok: false, error: 'No CSV text.' };
    const lines = src.split('\n').filter((l) => l.length);
    if (lines.length < 2) return { ok: false, error: 'A CSV needs a header line and at least one data row.' };
    const delim = guessDelim(lines[0]);
    const header = splitLine(lines[0], delim);
    const cols = header.map((h) => h.trim()).filter(Boolean);
    if (!cols.length) return { ok: false, error: 'No columns found in the header.' };
    const rows = [];
    for (let i = 1; i < lines.length && rows.length < MAX_ROWS; i++) {
      const cells = splitLine(lines[i], delim);
      if (cells.length === 1 && !cells[0]) continue;
      rows.push(cols.map((c, j) => cells[j] == null ? '' : cells[j].trim()));
    }
    return { ok: true, cols, rows };
  }
  function guessDelim(line) {
    const candidates = [',', ';', '\t', '|'];
    let best = ',', n = -1;
    for (const d of candidates) {
      const c = splitLine(line, d).length;
      if (c > n) { n = c; best = d; }
    }
    return best;
  }
  function splitLine(line, delim) {
    const out = []; let cur = ''; let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQ) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') inQ = false;
        else cur += ch;
      } else if (ch === '"') inQ = true;
      else if (ch === delim) { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out;
  }
  function isNum(v) {
    if (v == null || String(v).trim() === '') return false;
    const n = Number(String(v).replace(/,/g, ''));
    return !isNaN(n);
  }
  function summarize(cols, rows) {
    return cols.map((c, j) => {
      const vals = rows.map((r) => r[j] == null ? '' : String(r[j]).trim());
      const missing = vals.filter((v) => v === '').length;
      const numeric = vals.filter(isNum);
      const summary = { column: c, total: vals.length, missing };
      if (numeric.length >= Math.max(1, vals.length * 0.5)) {
        const nums = numeric.map((v) => Number(v.replace(/,/g, '')));
        const sum = nums.reduce((a, b) => a + b, 0);
        summary.kind = 'numeric';
        summary.min = Math.min.apply(null, nums);
        summary.max = Math.max.apply(null, nums);
        summary.average = Math.round((sum / nums.length) * 100) / 100;
      } else {
        const counts = {};
        vals.forEach((v) => { if (v !== '') counts[v] = (counts[v] || 0) + 1; });
        const unique = Object.keys(counts).length;
        summary.kind = 'category';
        summary.unique = unique;
        summary.top = Object.keys(counts).sort((a, b) => counts[b] - counts[a]).slice(0, 6)
          .map((k) => ({ value: k, count: counts[k] }));
      }
      return summary;
    });
  }
  function sample(cols, rows) {
    return rows.slice(0, 12).map((r) => cols.map((c, j) => c + '=' + (r[j] == null ? '' : r[j])).join(' | ')).join('\n');
  }

  async function listDatasets() {
    return (await ctx.db.getAll('datasets')).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }
  async function importDataset(name, text) {
    const parsed = parseCsv(text);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const label = String(name || '').trim() || ('dataset-' + new Date().toISOString().slice(0, 10));
    const summaries = summarize(parsed.cols, parsed.rows);
    const id = await ctx.db.add('datasets', {
      name: label, cols: parsed.cols, rows: parsed.rows.slice(0, 400),
      rowTotal: parsed.rows.length, summaries, createdAt: new Date().toISOString()
    });
    return { ok: true, id, cols: parsed.cols, rowTotal: parsed.rows.length };
  }
  async function removeDataset(id) { await ctx.db.remove('datasets', id); return { ok: true }; }

  /* ---------- AI insights (BYOK, no proxy) ---------- */
  function datasetText(ds) {
    const sums = (ds.summaries || []).map((s) =>
      '- ' + s.column + ' [' + s.kind + ']: ' + (s.kind === 'numeric'
        ? 'min ' + s.min + ', max ' + s.max + ', average ' + s.average
        : 'unique ' + s.unique + (s.top && s.top.length ? ', top: ' + s.top.map((t) => t.value + ' x' + t.count).join(', ') : '')) +
      ', missing ' + s.missing + '/' + s.total).join('\n');
    return 'Dataset: ' + ds.name + ' (' + ds.rowTotal + ' rows, ' + (ds.cols || []).length + ' columns)\nColumn summaries:\n' + sums +
      '\n\nSample rows (first 12):\n' + sample(ds.cols, ds.rows);
  }
  async function generateInsights(opts) {
    opts = opts || {};
    if (!isPro() && aiLimit && aiLimit.remaining() === 0) {
      return { ok: false, error: 'Free plan AI generations are used up this month (up to ~' + maxAI + '). Pro removes the limit.' };
    }
    const sets = await listDatasets();
    if (!sets.length) return { ok: false, error: 'Import a CSV first, then ask for AI insights.' };
    const apiKey = (ctx.settings && ctx.settings.getKey()) || '';
    const r = await ctx.gemini.extract(datasetText(sets[0]), { mock: !!opts.mock, apiKey, provider: 'gemini' });
    if (!r.ok) return { ok: false, error: r.error || 'AI request failed.' };
    if (!isPro() && aiLimit) aiLimit.recordUsage();
    return { ok: true, data: r.data };
  }

  /* ---------- export (Pro) ---------- */
  async function exportAnalysis() {
    if (!isPro()) return { ok: false, error: 'Analysis export is a Pro feature. Upgrade to Pro to export your analysis.' };
    const sets = await listDatasets();
    if (!sets.length) return { ok: false, error: 'Nothing to export yet.' };
    const ds = sets[0];
    const lines = ['dataset,column,type,min,max,average,unique,missing'];
    (ds.summaries || []).forEach((s) => {
      lines.push([ds.name, s.column, s.kind, s.min != null ? s.min : '', s.max != null ? s.max : '', s.average != null ? s.average : '', s.unique != null ? s.unique : '', s.missing].join(','));
    });
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'datapulsely-summary.csv';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    return { ok: true, count: (ds.summaries || []).length, file: 'datapulsely-summary.csv' };
  }

  /* ---------- charts (local, CSS bars) ---------- */
  function barChart(cols, rows) {
    const j = Math.max(0, cols.indexOf('month') >= 0 ? cols.indexOf('month') : 0);
    return { j, cols };
  }

  /* ---------- UI ---------- */
  async function render(el) {
    const api = el.__api;
    const sets = await listDatasets();
    const current = sets[0];
    const aiLeft = aiLimit ? aiLimit.remaining() : maxAI;

    const sumRows = current ? (current.summaries || []).map((s) =>
      '<div class="item"><b>' + esc(s.column) + '</b> <span class="muted small">[' + s.kind + '] ' +
      (s.kind === 'numeric' ? 'min ' + s.min + ' / max ' + s.max + ' / avg ' + s.average : 'unique ' + s.unique + (s.top && s.top.length ? ' - top: ' + s.top.map((t) => esc(t.value) + ' x' + t.count).join(', ') : '')) +
      ' - missing ' + s.missing + '/' + s.total + '</span></div>').join('') : '';
    const chart = current ? renderChart(current.cols, current.rows) : '';
    const setRows = sets.slice(0, 8).map((d) =>
      '<div class="item"><b>' + esc(d.name) + '</b> <span class="muted small">' + d.rowTotal + ' rows, ' + (d.cols || []).length + ' columns</span>' +
      '<span class="grow"></span><button class="ghost" data-del="' + esc(d.id) + '">Delete</button></div>').join('');

    el.innerHTML =
      '<div class="panel"><h2>Import a CSV</h2>' +
      '<div class="row"><input type="file" data-x="file" accept=".csv,.txt,.tsv" /><input data-x="name" placeholder="Dataset name" style="flex:1" /></div>' +
      '<label><span>Paste CSV here (or drop a file above)</span><textarea data-x="csv" rows="6" placeholder="name,amount,month\nWidget,12.5,2026-01"></textarea></label>' +
      '<div class="row"><button class="primary" data-x="import">Analyse CSV</button><button class="ghost" data-x="exp">Export analysis (Pro)</button></div>' +
      '<p class="muted small" data-x="notice"></p>' +
      '</div>' +
      '<div class="panel"><h2>Column summaries</h2><div class="list" data-x="sums">' + (sumRows || '<p class="muted">Import a CSV to see column summaries.</p>') + '</div>' +
      '<p class="muted small">Local only. Up to ' + MAX_ROWS + ' rows are analysed; nothing is uploaded.</p></div>' +
      '<div class="panel"><h2>Quick chart</h2>' + chart + '</div>' +
      '<div class="panel"><h2>Your datasets</h2><div class="list" data-x="sets">' + (setRows || '<p class="muted">No datasets yet.</p>') + '</div>' +
      '<p class="muted small">Free plan: unlimited local analysis plus up to ~' + maxAI + ' AI generations per month. Pro unlocks unlimited AI and export.</p></div>' +
      '<div class="panel"><h2>AI insights</h2>' +
      '<p class="muted small">Uses your own Gemini key, sent directly from your browser to the provider. We are not in the middle. ' + (isPro() ? 'Pro: unlimited.' : 'Free: up to ~' + maxAI + ' per month, ' + aiLeft + ' left.') + '</p>' +
      '<div class="row"><button class="ghost" data-x="ai">Generate insights</button><button class="ghost" data-x="aimock">Preview (offline demo)</button></div>' +
      '<div data-x="aiout" class="small"></div>' +
      '<p class="muted small">' + CAPTION + ' ' + SCOPE + '</p></div>';

    const q = (x) => el.querySelector('[data-x="' + x + '"]');

    function renderChart(cols, rows) {
      if (!cols.length || !rows.length) return '<p class="muted">Import a CSV to see a chart.</p>';
      const j = Math.min(Math.max(0, cols.indexOf('month') >= 0 ? cols.indexOf('month') : 0), cols.length - 1);
      const buckets = {};
      rows.slice(0, 400).forEach((r) => { const k = r[j] == null ? '' : String(r[j]); if (k !== '') buckets[k] = (buckets[k] || 0) + 1; });
      const keys = Object.keys(buckets).sort().slice(0, 12);
      if (!keys.length) return '<p class="muted">No values in column "' + esc(cols[j]) + '".</p>';
      const max = Math.max.apply(null, keys.map((k) => buckets[k]));
      return '<div class="row">' + keys.map((k) =>
        '<div class="bar" style="height:' + Math.max(4, Math.round((buckets[k] / max) * 96)) + 'px" title="' + esc(k) + ': ' + buckets[k] + '"></div>').join('') + '</div>' +
        '<p class="muted small">Row counts for column "' + esc(cols[j]) + '" (up to ' + Math.min(rows.length, 400) + ' rows).</p>';
    }

    function renderAi(data) {
      const an = (data.anomalies || []).map((a) => '<li><b>' + esc(a.column) + '</b>: ' + esc(a.detail) + '</li>').join('');
      const ins = (data.insights || []).map((s) => '<li>' + esc(s) + '</li>').join('');
      q('[data-x="aiout"]').innerHTML =
        '<p><b>' + esc(data.summary || '') + '</b></p>' +
        (an ? '<p><b>Anomalies (flags, not audits):</b></p><ul>' + an + '</ul>' : '') +
        (ins ? '<p><b>Insights:</b></p><ul>' + ins + '</ul>' : '') +
        '<p class="muted small">' + CAPTION + '</p>';
    }

    q('[data-x="import"]').addEventListener('click', async () => {
      const text = q('csv').value;
      if (!text.trim()) { q('[data-x="notice"]').textContent = 'Paste CSV text or choose a file.'; return; }
      const r = await api.importDataset(q('name').value, text);
      q('[data-x="notice"]').textContent = r.ok ? 'Analysed locally: ' + r.cols.length + ' columns, ' + r.rowTotal + ' rows.' : r.error;
      if (r.ok) { q('name').value = ''; q('csv').value = ''; }
      await render(el);
    });
    q('[data-x="file"]').addEventListener('change', async () => {
      const f = q('file').files && q('file').files[0];
      if (!f) return;
      const text = await f.text();
      q('csv').value = text;
      if (!q('name').value) q('name').value = f.name.replace(/\.[^.]+$/, '');
    });
    q('[data-x="exp"]').addEventListener('click', async () => {
      const r = await api.exportAnalysis();
      q('[data-x="notice"]').textContent = r.ok ? 'Exported ' + r.count + ' column summaries to ' + r.file + '.' : r.error;
    });
    q('[data-x="ai"]').addEventListener('click', async () => {
      const r = await api.generateInsights({});
      if (r.ok) renderAi(r.data);
      else q('[data-x="aiout"]').innerHTML = '<p class="muted small">' + esc(r.error || 'Insights failed.') + '</p>';
    });
    q('[data-x="aimock"]').addEventListener('click', async () => {
      const r = await api.generateInsights({ mock: true });
      if (r.ok) renderAi(r.data);
      else q('[data-x="aiout"]').innerHTML = '<p class="muted small">' + esc(r.error || 'Insights failed.') + '</p>';
    });
    const setsBox = q('[data-x="sets"]');
    setsBox.querySelectorAll('[data-del]').forEach((b) => {
      b.addEventListener('click', async () => { await api.removeDataset(Number(b.dataset.del)); await render(el); });
    });
  }

  return { parseCsv, summarize, listDatasets, importDataset, removeDataset, generateInsights, exportAnalysis, render };
}