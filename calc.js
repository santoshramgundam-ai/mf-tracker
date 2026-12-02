(function (root) {
  const DAY = 86400000;

  // rows from mfapi.in: newest first [{date:'dd-mm-yyyy', nav:'12.34'}] -> ascending [[dayNumber, nav]]
  function parseNav(rows) {
    const out = [];
    for (let i = rows.length - 1; i >= 0; i--) {
      const d = rows[i].date.split('-');
      const t = Math.round(Date.UTC(+d[2], +d[1] - 1, +d[0]) / DAY);
      const v = parseFloat(rows[i].nav);
      if (v > 0) out.push([t, v]);
    }
    return out;
  }

  function idxAt(a, t) {
    let lo = 0, hi = a.length - 1, r = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (a[m][0] <= t) { r = m; lo = m + 1; } else hi = m - 1;
    }
    return r;
  }
  function navAt(a, t) { const i = idxAt(a, t); return i < 0 ? null : a[i][1]; }

  function cagr(a, years) {
    if (!a.length) return null;
    const last = a[a.length - 1];
    const t0 = last[0] - Math.round(years * 365.25);
    if (a[0][0] > t0 + 10) return null; // not enough history
    const s = navAt(a, t0) || a[0][1];
    return Math.pow(last[1] / s, 1 / years) - 1;
  }

  function rolling(a, years) {
    const out = [];
    const span = Math.round(years * 365.25);
    for (let i = 0; i < a.length; i += 3) {
      const t0 = a[i][0] - span;
      if (t0 < a[0][0]) continue;
      const s = navAt(a, t0);
      if (s) out.push(Math.pow(a[i][1] / s, 1 / years) - 1);
    }
    return out;
  }

  function median(x) {
    if (!x.length) return null;
    const s = x.slice().sort((p, q) => p - q), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  function window(a, years) {
    const t0 = a[a.length - 1][0] - Math.round(years * 365.25);
    const i = Math.max(0, idxAt(a, t0));
    return a.slice(i);
  }

  function maxDD(a, years) {
    if (a.length < 30) return null;
    const w = window(a, years);
    let peak = w[0][1], dd = 0;
    for (const p of w) { if (p[1] > peak) peak = p[1]; const d = p[1] / peak - 1; if (d < dd) dd = d; }
    return dd;
  }

  function vol(a, years) {
    if (a.length < 60) return null;
    const w = window(a, years);
    const r = [];
    for (let i = 1; i < w.length; i++) r.push(Math.log(w[i][1] / w[i - 1][1]));
    if (r.length < 30) return null;
    const mean = r.reduce((s, v) => s + v, 0) / r.length;
    const variance = r.reduce((s, v) => s + (v - mean) * (v - mean), 0) / (r.length - 1);
    return Math.sqrt(variance) * Math.sqrt(250);
  }

  function metrics(a, rf) {
    rf = rf == null ? 0.065 : rf;
    if (!a || a.length < 30) return null;
    const last = a[a.length - 1];
    const m = {
      last: last[1], lastT: last[0],
      histYears: (last[0] - a[0][0]) / 365.25,
      cagr1: cagr(a, 1), cagr3: cagr(a, 3), cagr5: cagr(a, 5),
      maxDD: maxDD(a, 5), vol: vol(a, 3)
    };
    const r3 = rolling(a, 3);
    m.roll3Med = median(r3);
    m.roll3Min = r3.length ? Math.min.apply(null, r3) : null;
    m.roll3Pct = r3.length ? r3.filter(x => x >= 0.10).length / r3.length : null; // share of 3Y windows >= 10%
    const base = m.cagr3 != null ? m.cagr3 : m.cagr1;
    m.sharpe = base != null && m.vol ? (base - rf) / m.vol : null;
    return m;
  }

  // direction: 1 = higher is better, -1 = lower is better
  const KEYS = {
    cagr3: 1, cagr5: 1, roll3Med: 1, roll3Min: 1, roll3Pct: 1, sharpe: 1, maxDD: 1, er: -1
  };

  // items: [{id, v:{key:value}}], weights {key:number} -> {id: score 0..100}
  function score(items, weights) {
    const res = {};
    items.forEach(it => { res[it.id] = null; });
    const acc = {};
    items.forEach(it => { acc[it.id] = { s: 0, w: 0 }; });
    Object.keys(KEYS).forEach(k => {
      const w = +weights[k] || 0;
      if (!w) return;
      const have = items.filter(it => it.v[k] != null && !isNaN(it.v[k]));
      if (!have.length) return;
      have.forEach(it => {
        let less = 0, eq = 0;
        have.forEach(o => {
          if (o.v[k] === it.v[k]) eq++;
          else if (KEYS[k] === 1 ? o.v[k] < it.v[k] : o.v[k] > it.v[k]) less++;
        });
        const pct = have.length === 1 ? 0.5 : (less + 0.5 * (eq - 1) + 0.5) / have.length;
        acc[it.id].s += w * pct;
        acc[it.id].w += w;
      });
    });
    items.forEach(it => {
      const a = acc[it.id];
      res[it.id] = a.w ? Math.round(100 * a.s / a.w) : null;
    });
    return res;
  }

  // flows: [{t: dayNumber, amt}] (investments negative, final value positive)
  function xirr(flows) {
    if (flows.length < 2) return null;
    const t0 = Math.min.apply(null, flows.map(f => f.t));
    const f = r => flows.reduce((s, c) => s + c.amt / Math.pow(1 + r, (c.t - t0) / 365), 0);
    let lo = -0.99, hi = 10;
    let flo = f(lo), fhi = f(hi);
    if (isNaN(flo) || isNaN(fhi) || flo * fhi > 0) return null;
    for (let i = 0; i < 200; i++) {
      const mid = (lo + hi) / 2, fm = f(mid);
      if (Math.abs(fm) < 1e-7) return mid;
      if (flo * fm < 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; }
    }
    return (lo + hi) / 2;
  }

  const api = { DAY, parseNav, idxAt, navAt, cagr, rolling, median, maxDD, vol, metrics, score, xirr, KEYS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Calc = api;
})(typeof self !== 'undefined' ? self : this);
