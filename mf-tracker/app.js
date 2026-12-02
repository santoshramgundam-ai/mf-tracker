(function () {
  const C = Calc;
  const DAY = C.DAY;
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const DEFAULT_W = { cagr3: 20, cagr5: 15, roll3Med: 20, roll3Min: 10, roll3Pct: 10, sharpe: 15, maxDD: 10, er: 10 };
  const W_LABELS = {
    cagr3: '3Y return', cagr5: '5Y return', roll3Med: 'Median 3Y rolling return',
    roll3Min: 'Worst 3Y rolling return', roll3Pct: '% of 3Y windows above 10%',
    sharpe: 'Sharpe ratio', maxDD: 'Max drawdown (5Y)', er: 'Expense ratio (lower is better)'
  };

  // ---------- state ----------
  function fresh() { return { funds: [], sips: [], weights: Object.assign({}, DEFAULT_W), rf: 6.5 }; }
  function load() {
    try {
      const s = JSON.parse(localStorage.getItem('mf_state'));
      if (s) return Object.assign(fresh(), s, { weights: Object.assign({}, DEFAULT_W, s.weights || {}) });
    } catch (e) {}
    return fresh();
  }
  let S = load();
  function save() { try { localStorage.setItem('mf_state', JSON.stringify(S)); } catch (e) { toast('Storage full'); } }

  const NAV = {};   // code -> [[day, nav]]
  const M = {};     // code -> metrics
  const SC = {};    // code -> score
  let view = 'rank', detail = null, results = [], lastQ = '', busy = '';

  // ---------- helpers ----------
  const todayDay = () => Math.floor(Date.now() / DAY);
  const todayISO = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const dayOf = iso => { const p = iso.split('-'); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / DAY); };
  const isoOf = day => new Date(day * DAY).toISOString().slice(0, 10);
  const pct = (x, d) => x == null || isNaN(x) ? '–' : (x * 100).toFixed(d == null ? 1 : d) + '%';
  const num = (x, d) => x == null || isNaN(x) ? '–' : x.toFixed(d == null ? 2 : d);
  const inr = x => x == null || isNaN(x) ? '–' : '₹' + Math.round(x).toLocaleString('en-IN');
  const cls = x => x == null ? '' : x >= 0 ? 'ok' : 'bad';
  function toast(msg) {
    const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
    document.body.appendChild(t); setTimeout(() => t.remove(), 2600);
  }

  // ---------- data ----------
  async function fetchJSON(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }
  function readCache(code) {
    try { return JSON.parse(localStorage.getItem('mf_nav_' + code)); } catch (e) { return null; }
  }
  async function getNav(code, force) {
    const c = readCache(code);
    if (c && !force && Date.now() - c.ts < 12 * 3600 * 1000) { NAV[code] = c.d; return; }
    try {
      const j = await fetchJSON('https://api.mfapi.in/mf/' + code);
      let d = C.parseNav(j.data || []);
      const cut = todayDay() - 3660;
      d = d.filter(p => p[0] >= cut);
      NAV[code] = d;
      try { localStorage.setItem('mf_nav_' + code, JSON.stringify({ ts: Date.now(), d: d.map(p => [p[0], +p[1].toFixed(4)]) })); } catch (e) {}
      const f = S.funds.find(x => x.code === code);
      if (f && j.meta) { f.cat = j.meta.scheme_category || f.cat; f.house = j.meta.fund_house || f.house; save(); }
    } catch (e) {
      if (c) NAV[code] = c.d; else throw e;
    }
  }
  function compute() {
    const items = [];
    S.funds.forEach(f => {
      const a = NAV[f.code];
      M[f.code] = a ? C.metrics(a, S.rf / 100) : null;
      if (M[f.code]) {
        const er = f.er !== '' && f.er != null && !isNaN(+f.er) ? +f.er : null;
        items.push({ id: f.code, v: Object.assign({}, M[f.code], { er }) });
      }
    });
    const sc = C.score(items, S.weights);
    S.funds.forEach(f => { SC[f.code] = sc[f.code] == null ? null : sc[f.code]; });
  }
  async function loadAll(force) {
    busy = 'Updating NAVs…'; render();
    const fails = [];
    await Promise.all(S.funds.map(f => getNav(f.code, force).catch(() => fails.push(f.name))));
    busy = ''; compute(); render();
    if (fails.length) toast('Could not load: ' + fails.length + ' fund(s). Offline?');
  }

  // ---------- SIP math ----------
  function fundSips(code) { return S.sips.filter(s => s.code === code); }
  function fundStats(code) {
    const a = NAV[code], m = M[code];
    const ent = fundSips(code);
    if (!ent.length || !a || !a.length) return null;
    const invested = ent.reduce((s, e) => s + e.amount, 0);
    const units = ent.reduce((s, e) => s + e.units, 0);
    const last = a[a.length - 1];
    const value = units * last[1];
    const flows = ent.map(e => ({ t: dayOf(e.date), amt: -e.amount }));
    flows.push({ t: Math.max(last[0], ...flows.map(f => f.t)), amt: value });
    return { invested, units, value, gain: value - invested, xirr: C.xirr(flows), flows };
  }
  function totalStats() {
    let invested = 0, value = 0, flows = [];
    S.funds.forEach(f => {
      const st = fundStats(f.code);
      if (st) { invested += st.invested; value += st.value; flows = flows.concat(st.flows); }
    });
    if (!flows.length) return null;
    return { invested, value, gain: value - invested, xirr: C.xirr(flows) };
  }

  // ---------- views ----------
  function verdict(s) {
    if (s == null) return ['–', ''];
    if (s >= 70) return [s, 'b-strong'];
    if (s >= 45) return [s, 'b-watch'];
    return [s, 'b-weak'];
  }

  function vRank() {
    if (!S.funds.length) return '<h1>Funds</h1><div class="card">No funds yet. Open <b>Add</b>, search a fund (e.g. "parag parikh flexi direct growth") and tap +.</div>';
    const list = S.funds.slice().sort((a, b) => (SC[b.code] == null ? -1 : SC[b.code]) - (SC[a.code] == null ? -1 : SC[a.code]));
    return '<div class="row"><h1>Funds</h1><button class="sec sm" data-act="refreshAll">Refresh</button></div>' +
      (busy ? '<div class="mut">' + busy + '</div>' : '') +
      list.map(f => {
        const m = M[f.code], [s, c] = verdict(SC[f.code]);
        return '<div class="card" data-act="open" data-code="' + f.code + '">' +
          '<div class="row"><div><b>' + esc(f.name) + '</b><div class="mut">' + esc(f.cat || '') + '</div></div><div class="badge ' + c + '">' + s + '</div></div>' +
          (m ? '<div class="grid">' +
            g('1Y', pct(m.cagr1)) + g('3Y', pct(m.cagr3)) + g('5Y', pct(m.cagr5)) + g('Roll 3Y', pct(m.roll3Med)) +
            g('Worst 3Y', pct(m.roll3Min)) + g('Max DD', pct(m.maxDD, 0)) + g('Sharpe', num(m.sharpe)) + g('ER', f.er !== '' && f.er != null ? f.er + '%' : '–') +
            '</div>' : '<div class="mut" style="margin-top:8px">Loading data…</div>') + '</div>';
      }).join('') +
      '<div class="note">Score (0–100) ranks each fund against the others in your list using the weights in More. 70+ strong, 45–69 watch, below 45 weak. It is a study aid, not advice. Always compare funds within the same category.</div>';
  }
  const g = (l, v) => '<div><b>' + v + '</b><span>' + l + '</span></div>';

  function chart(a) {
    if (!a || a.length < 5) return '';
    const w = a.slice(Math.max(0, C.idxAt(a, a[a.length - 1][0] - 1826)));
    const step = Math.max(1, Math.floor(w.length / 200));
    const pts = w.filter((p, i) => i % step === 0 || i === w.length - 1);
    const t0 = pts[0][0], t1 = pts[pts.length - 1][0] || t0 + 1;
    let lo = Infinity, hi = -Infinity; pts.forEach(p => { lo = Math.min(lo, p[1]); hi = Math.max(hi, p[1]); });
    const X = t => 6 + (t - t0) / (t1 - t0 || 1) * 288, Y = v => 144 - (v - lo) / (hi - lo || 1) * 132;
    return '<svg class="chart" viewBox="0 0 300 150" preserveAspectRatio="none"><polyline fill="none" stroke="#34d399" stroke-width="1.8" points="' +
      pts.map(p => X(p[0]).toFixed(1) + ',' + Y(p[1]).toFixed(1)).join(' ') + '"/></svg>' +
      '<div class="row mut"><span>' + isoOf(t0) + '</span><span>NAV ₹' + num(pts[pts.length - 1][1], 2) + '</span></div>';
  }

  function vDetail() {
    const f = S.funds.find(x => x.code === detail);
    if (!f) { detail = null; return vRank(); }
    const m = M[f.code], st = fundStats(f.code), [s, c] = verdict(SC[f.code]);
    return '<button class="sec sm" data-act="back">← Back</button>' +
      '<div class="row"><h1>' + esc(f.name) + '</h1><div class="badge ' + c + '">' + s + '</div></div>' +
      '<div class="mut">' + esc(f.cat || '') + ' · ' + esc(f.house || '') + '</div>' +
      '<div class="card">' + chart(NAV[f.code]) + '</div>' +
      (m ? '<div class="card"><div class="grid">' +
        g('1Y', pct(m.cagr1)) + g('3Y', pct(m.cagr3)) + g('5Y', pct(m.cagr5)) + g('Volatility', pct(m.vol)) +
        g('Roll 3Y med', pct(m.roll3Med)) + g('Worst 3Y', pct(m.roll3Min)) + g('3Y > 10%', pct(m.roll3Pct, 0)) + g('Sharpe', num(m.sharpe)) +
        g('Max DD 5Y', pct(m.maxDD)) + g('History', num(m.histYears, 1) + 'y') + g('Latest NAV', num(m.last)) + g('As of', isoOf(m.lastT).slice(5)) +
        '</div></div>' : '') +
      '<div class="card"><label>Expense ratio % (from AMFI / Value Research, direct plan)</label><input type="number" step="0.01" data-fld="er" data-code="' + f.code + '" value="' + esc(f.er) + '">' +
      '<label>Monthly SIP amount (₹), 0 = not in my SIP</label><input type="number" step="100" data-fld="plan" data-code="' + f.code + '" value="' + (f.plan || 0) + '"></div>' +
      (st ? '<div class="card"><div class="grid">' + g('Invested', inr(st.invested)) + g('Value', inr(st.value)) + g('Gain', '<span class="' + cls(st.gain) + '">' + inr(st.gain) + '</span>') + g('XIRR', '<span class="' + cls(st.xirr) + '">' + pct(st.xirr) + '</span>') + '</div></div>' : '') +
      '<div class="row"><button data-act="mark" data-code="' + f.code + '">Log this month\'s buy</button><button class="danger" data-act="remove" data-code="' + f.code + '">Remove fund</button></div>';
  }

  function vAdd() {
    return '<h1>Add fund</h1><div class="card"><label>Search by name (add "direct growth" for the right plan)</label>' +
      '<input id="q" value="' + esc(lastQ) + '" placeholder="e.g. nifty 50 index direct growth">' +
      '<div style="margin-top:8px"><button data-act="search">Search</button></div></div>' +
      (busy ? '<div class="mut">' + busy + '</div>' : '') +
      results.map(r => '<div class="card row"><div>' + esc(r.schemeName) + '<div class="mut">Code ' + r.schemeCode + '</div></div>' +
        (S.funds.some(f => f.code === String(r.schemeCode)) ? '<span class="mut">Added</span>' : '<button class="sm" data-act="add" data-code="' + r.schemeCode + '" data-name="' + esc(r.schemeName) + '">+</button>') + '</div>').join('');
  }

  function vSip() {
    const ym = todayISO().slice(0, 7), tot = totalStats();
    const planned = S.funds.filter(f => +f.plan > 0);
    const plannedSum = planned.reduce((s, f) => s + +f.plan, 0);
    let h = '<h1>Monthly SIP</h1>';
    h += '<div class="card"><div class="grid">' + (tot ? g('Invested', inr(tot.invested)) + g('Value', inr(tot.value)) + g('Gain', '<span class="' + cls(tot.gain) + '">' + inr(tot.gain) + '</span>') + g('XIRR', '<span class="' + cls(tot.xirr) + '">' + pct(tot.xirr) + '</span>') : '<div style="grid-column:1/-1">No purchases logged yet</div>') + '</div></div>';
    h += '<h2>This month · plan ' + inr(plannedSum) + '</h2>';
    h += planned.length ? planned.map(f => {
      const done = fundSips(f.code).some(e => e.date.slice(0, 7) === ym);
      return '<div class="card row"><div class="chk"><span class="dot ' + (done ? 'done' : '') + '"></span><div>' + esc(f.name) + '<div class="mut">' + inr(f.plan) + '</div></div></div>' +
        (done ? '<span class="mut">Done</span>' : '<button class="sm" data-act="mark" data-code="' + f.code + '">Mark bought</button>') + '</div>';
    }).join('') : '<div class="card mut">Open a fund and set its monthly SIP amount.</div>';
    h += '<h2>Log a purchase</h2><div class="card">' +
      '<label>Fund</label><select id="eFund">' + S.funds.map(f => '<option value="' + f.code + '">' + esc(f.name) + '</option>').join('') + '</select>' +
      '<label>Date</label><input id="eDate" type="date" value="' + todayISO() + '">' +
      '<label>Amount (₹)</label><input id="eAmt" type="number" step="100">' +
      '<label>Units (optional, auto from NAV if empty)</label><input id="eUnits" type="number" step="0.001">' +
      '<div style="margin-top:10px"><button data-act="addentry">Save</button></div></div>';
    const per = S.funds.map(f => [f, fundStats(f.code)]).filter(x => x[1]);
    if (per.length) {
      h += '<h2>By fund</h2><div class="card"><table class="tbl"><tr><th>Fund</th><th>Invested</th><th>Value</th><th>XIRR</th></tr>' +
        per.map(([f, s]) => '<tr><td>' + esc(f.name.slice(0, 28)) + '</td><td>' + inr(s.invested) + '</td><td>' + inr(s.value) + '</td><td class="' + cls(s.xirr) + '">' + pct(s.xirr) + '</td></tr>').join('') + '</table></div>';
    }
    if (S.sips.length) {
      h += '<h2>History</h2>' + S.sips.slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 40).map(e => {
        const f = S.funds.find(x => x.code === e.code);
        return '<div class="card row"><div>' + esc(f ? f.name : e.code) + '<div class="mut">' + e.date + ' · ' + inr(e.amount) + ' · ' + e.units.toFixed(3) + ' units</div></div><button class="sec sm" data-act="delentry" data-id="' + e.id + '">✕</button></div>';
      }).join('');
    }
    return h;
  }

  function vMore() {
    return '<h1>More</h1><h2>Score weights</h2><div class="card">' +
      Object.keys(W_LABELS).map(k => '<label>' + W_LABELS[k] + '</label><input type="number" min="0" max="100" data-w="' + k + '" value="' + S.weights[k] + '">').join('') +
      '<label>Risk-free rate % (for Sharpe)</label><input type="number" step="0.1" data-fld="rf" value="' + S.rf + '">' +
      '<div style="margin-top:10px"><button class="sec sm" data-act="resetW">Reset weights</button></div></div>' +
      '<h2>Backup</h2><div class="card"><div class="row"><button data-act="export">Export backup</button>' +
      '<label class="btn" style="margin:0;color:#0b1220">Import<input id="imp" type="file" accept=".json" style="display:none"></label></div>' +
      '<div class="mut" style="margin-top:8px">Your funds and SIP log live only on this phone. Export a backup now and then.</div></div>' +
      '<h2>Install</h2><div class="card mut">Android Chrome: menu ⋮ → Add to Home screen. iPhone Safari: Share → Add to Home Screen.</div>' +
      '<div class="note">NAV data: AMFI via mfapi.in. Past returns do not guarantee future returns. This app helps you study funds; it is not investment advice.</div>';
  }

  function render() {
    const v = view === 'rank' ? (detail ? vDetail() : vRank()) : view === 'add' ? vAdd() : view === 'sip' ? vSip() : vMore();
    const a = $('#app'), keepQ = view === 'add' && document.activeElement && document.activeElement.id === 'q';
    a.innerHTML = v;
    if (keepQ) { const q = $('#q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
    const tabs = [['rank', '📊', 'Funds'], ['add', '➕', 'Add'], ['sip', '🗓️', 'SIP'], ['more', '⚙️', 'More']];
    $('#nav').innerHTML = tabs.map(t => '<button data-act="tab" data-v="' + t[0] + '" class="' + (view === t[0] ? 'on' : '') + '"><i>' + t[1] + '</i>' + t[2] + '</button>').join('');
  }

  // ---------- actions ----------
  async function doSearch() {
    const q = ($('#q').value || '').trim(); lastQ = q;
    if (q.length < 3) return toast('Type at least 3 letters');
    busy = 'Searching…'; render();
    try {
      const r = await fetchJSON('https://api.mfapi.in/mf/search?q=' + encodeURIComponent(q));
      const rank = n => { n = n.toLowerCase(); return (n.includes('direct') ? 2 : 0) + (n.includes('growth') ? 1 : 0) - (n.includes('idcw') || n.includes('dividend') ? 3 : 0); };
      results = r.sort((a, b) => rank(b.schemeName) - rank(a.schemeName)).slice(0, 40);
      if (!results.length) toast('No results');
    } catch (e) { toast('Search failed. Check internet.'); }
    busy = ''; render();
  }

  async function addFund(code, name) {
    code = String(code);
    if (S.funds.some(f => f.code === code)) return;
    S.funds.push({ code, name, cat: '', house: '', er: '', plan: 0 }); save();
    busy = 'Loading ' + name + '…'; render();
    try { await getNav(code, true); } catch (e) { toast('Could not load NAV'); }
    busy = ''; compute(); render(); toast('Added');
  }

  function markBought(code) {
    const a = NAV[code], f = S.funds.find(x => x.code === code);
    if (!a || !a.length) return toast('NAV not loaded yet');
    let amt = +f.plan;
    if (!(amt > 0)) { amt = +prompt('Amount (₹) invested in ' + f.name + '?', '1000'); if (!(amt > 0)) return; }
    const last = a[a.length - 1];
    S.sips.push({ id: Date.now() + '' + Math.floor(Math.random() * 1000), code, date: todayISO(), amount: amt, units: amt / last[1] });
    save(); render(); toast('Logged at NAV ' + last[1].toFixed(2));
  }

  function addEntry() {
    const code = $('#eFund') && $('#eFund').value, date = $('#eDate').value, amt = +$('#eAmt').value;
    let units = +$('#eUnits').value;
    if (!code || !date || !(amt > 0)) return toast('Fund, date and amount needed');
    if (!(units > 0)) {
      const nav = NAV[code] && C.navAt(NAV[code], dayOf(date));
      if (!nav) return toast('No NAV for that date. Enter units.');
      units = amt / nav;
    }
    S.sips.push({ id: Date.now() + '' + Math.floor(Math.random() * 1000), code, date, amount: amt, units });
    save(); render(); toast('Saved');
  }

  function exportData() {
    const blob = new Blob([JSON.stringify(S, null, 1)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = 'mf-tracker-backup-' + todayISO() + '.json'; a.click();
  }

  document.addEventListener('click', e => {
    const el = e.target.closest('[data-act]'); if (!el) return;
    const act = el.dataset.act, code = el.dataset.code;
    if (act === 'tab') { view = el.dataset.v; detail = null; render(); window.scrollTo(0, 0); }
    else if (act === 'open') { detail = code; render(); window.scrollTo(0, 0); }
    else if (act === 'back') { detail = null; render(); }
    else if (act === 'search') doSearch();
    else if (act === 'add') addFund(code, el.dataset.name);
    else if (act === 'refreshAll') loadAll(true);
    else if (act === 'mark') markBought(code);
    else if (act === 'addentry') addEntry();
    else if (act === 'delentry') { if (confirm('Delete this entry?')) { S.sips = S.sips.filter(s => s.id !== el.dataset.id); save(); render(); } }
    else if (act === 'remove') {
      if (confirm('Remove this fund and its SIP entries?')) {
        S.funds = S.funds.filter(f => f.code !== code); S.sips = S.sips.filter(s => s.code !== code);
        save(); detail = null; compute(); render();
      }
    }
    else if (act === 'export') exportData();
    else if (act === 'resetW') { S.weights = Object.assign({}, DEFAULT_W); save(); compute(); render(); }
  });

  document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'q') doSearch(); });

  document.addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.fld === 'er' || t.dataset.fld === 'plan') {
      const f = S.funds.find(x => x.code === t.dataset.code);
      if (f) { f[t.dataset.fld] = t.dataset.fld === 'plan' ? (+t.value || 0) : t.value; save(); compute(); render(); }
    } else if (t.dataset.fld === 'rf') { S.rf = +t.value || 0; save(); compute(); }
    else if (t.dataset.w) { S.weights[t.dataset.w] = Math.max(0, +t.value || 0); save(); compute(); }
    else if (t.id === 'imp' && t.files[0]) {
      const r = new FileReader();
      r.onload = () => {
        try {
          const d = JSON.parse(r.result);
          if (!Array.isArray(d.funds)) throw 0;
          S = Object.assign(fresh(), d, { weights: Object.assign({}, DEFAULT_W, d.weights || {}) });
          save(); loadAll(true); toast('Imported');
        } catch (x) { toast('Not a valid backup file'); }
      };
      r.readAsText(t.files[0]);
    }
  });

  // ---------- start ----------
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  S.funds.forEach(f => { const c = readCache(f.code); if (c) NAV[f.code] = c.d; });
  compute(); render();
  if (S.funds.length) loadAll(false);
})();
