// Hand recap viewer: replays a finished hand move by move with every player's cards face up.
// Shared word-for-word by the Guandan Table site and Card Night; each site styles the rc-* classes.
(function (R) {
  const GD = () => globalThis.GD || (typeof window !== 'undefined' && window.GD);
  const NAMES = { 1: 'single', 2: 'pair', 3: 'triple', fh: 'full house', st: 'straight', tube: 'tube', plate: 'plate', bomb: 'bomb', sf: 'straight flush', kb: 'joker bomb' };
  const RK = r => ({ 11: 'J', 12: 'Q', 13: 'K', 14: 'A' }[r] || String(r));
  const PLACE = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th'];
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const combo = c => (c ? NAMES[c.t] + (c.t === 'bomb' ? ' of ' + c.n : '') : '');

  // Every position of the hand: frame 0 is the start, frame k is after move k.
  function frames(rec) {
    const out = [];
    let hands = {}, table = null, done = [];
    for (let i = 0; i < rec.n; i++) hands[i] = (rec.start[i] || []).slice();
    out.push({ hands: JSON.parse(JSON.stringify(hands)), table: null, move: null, done: [] });
    rec.moves.forEach(m => {
      if (m.t === 'play') {
        m.ids.forEach(id => { const k = hands[m.s].indexOf(id); if (k >= 0) hands[m.s].splice(k, 1); });
        table = { s: m.s, ids: m.ids, c: m.c };
        if (!hands[m.s].length) done = [...done, m.s];
      } else if (m.clr) table = null;
      out.push({ hands: JSON.parse(JSON.stringify(hands)), table, move: m, done: done.slice() });
    });
    return out;
  }

  function moveText(rec, m) {
    if (!m) return 'Start of the hand. ' + esc(rec.names[rec.lead]) + ' leads.';
    const who = '<b>' + esc(rec.names[m.s]) + '</b>';
    if (m.t === 'play') return who + ' played a ' + combo(m.c);
    if (m.t === 'auto') return who + ' passed automatically (too few cards)';
    if (m.t === 'timeout') return who + ' ran out of time and passed';
    if (m.t === 'skip') return who + ' ran out of time; the lead moved on';
    return who + ' passed';
  }

  // opts: { card(id, L) -> html, me, team(seat) -> 0|1, teamName(t), onClose() }
  function mount(el, recaps, opts) {
    const list = (recaps || []).slice().sort((a, b) => a.hand - b.hand);
    if (!list.length) { el.innerHTML = '<div class="rc"><p>No finished hands to review yet.</p><button class="rc-btn" data-rc="close">Close</button></div>'; bind(); return; }
    let hi = list.findIndex(r => r.hand === opts.hand);
    if (hi < 0) hi = list.length - 1;
    let fr = frames(list[hi]), k = 0, timer = null;
    const me = opts.me ?? -1;

    function draw() {
      const rec = list[hi], f = fr[k], L = rec.L;
      const order = Array.from({ length: rec.n }, (_, i) => (Math.max(me, 0) + i) % rec.n);
      const rows = order.map(s => {
        const h = f.hands[s] || [];
        const place = f.done.indexOf(s);
        const acting = f.move && f.move.s === s;
        const cards = h.length ? h.map(id => opts.card(id, L)).join('') : '<span class="rc-empty">out</span>';
        return '<div class="rc-row t' + opts.team(s) + (acting ? ' acting' : '') + (place >= 0 ? ' out' : '') + '">' +
          '<div class="rc-who"><span class="rc-dot t' + opts.team(s) + '"></span><b>' + esc(rec.names[s]) + '</b>' + (s === me ? ' <small>(you)</small>' : '') +
          '<span class="rc-n">' + (place >= 0 ? PLACE[place] : h.length + ' left') + '</span></div>' +
          '<div class="rc-cards">' + cards + '</div></div>';
      }).join('');
      const tbl = f.table ? '<div class="rc-table"><div class="rc-tcards">' + f.table.ids.map(id => opts.card(id, L)).join('') + '</div><div class="rc-tlabel">' + esc(rec.names[f.table.s]) + ': ' + combo(f.table.c) + '</div></div>'
        : '<div class="rc-table empty"><div class="rc-tlabel">' + (k === 0 ? 'Nothing played yet' : 'Table cleared: new lead') + '</div></div>';
      const tabs = list.map((r, i) => '<button class="rc-tab' + (i === hi ? ' on' : '') + '" data-rc="hand" data-i="' + i + '">Hand ' + r.hand + '</button>').join('');
      const res = rec.result ? opts.teamName(rec.result.T) + ' won the hand' + (rec.result.won ? ' and the game' : ', +' + rec.result.up + ' (' + RK(rec.result.before) + ' → ' + RK(rec.result.after) + ')') : '';
      el.innerHTML = '<div class="rc">' +
        '<div class="rc-head"><b>Hand ' + rec.hand + ' recap</b><span class="rc-sub">playing ' + RK(L) + 's · wild ♥' + RK(L) + (res ? ' · ' + res : '') + '</span><button class="rc-x" data-rc="close" aria-label="Close recap">✕</button></div>' +
        (list.length > 1 ? '<div class="rc-tabs">' + tabs + '</div>' : '') +
        '<div class="rc-move">' + moveText(rec, f.move) + '</div>' + tbl +
        '<div class="rc-ctl"><button class="rc-btn" data-rc="first" aria-label="Start">⏮</button><button class="rc-btn" data-rc="prev" aria-label="Back one move">◀</button>' +
        '<button class="rc-btn rc-play" data-rc="play">' + (timer ? '⏸ Pause' : '▶ Play') + '</button>' +
        '<button class="rc-btn" data-rc="next" aria-label="Forward one move">▶</button><button class="rc-btn" data-rc="last" aria-label="End">⏭</button></div>' +
        '<div class="rc-slide"><input type="range" min="0" max="' + (fr.length - 1) + '" value="' + k + '" data-rc="seek" aria-label="Move"><span>' + k + ' / ' + (fr.length - 1) + '</span></div>' +
        '<div class="rc-rows">' + rows + '</div></div>';
    }
    function stop() { clearInterval(timer); timer = null; }
    function go(n) { k = Math.max(0, Math.min(fr.length - 1, n)); if (k === fr.length - 1) stop(); draw(); }
    function bind() {
      el.onclick = e => {
        const b = e.target.closest('[data-rc]');
        if (!b) return;
        const a = b.dataset.rc;
        if (a === 'close') { stop(); el.innerHTML = ''; opts.onClose && opts.onClose(); return; }
        if (!list.length) return;
        if (a === 'hand') { stop(); hi = +b.dataset.i; fr = frames(list[hi]); k = 0; draw(); }
        else if (a === 'first') { stop(); go(0); }
        else if (a === 'last') { stop(); go(fr.length - 1); }
        else if (a === 'prev') { stop(); go(k - 1); }
        else if (a === 'next') { stop(); go(k + 1); }
        else if (a === 'play') {
          if (timer) { stop(); draw(); return; }
          if (k >= fr.length - 1) k = 0;
          timer = setInterval(() => go(k + 1), 900);
          draw();
        }
      };
      el.oninput = e => { if (e.target.dataset && e.target.dataset.rc === 'seek') { stop(); go(+e.target.value); } };
    }
    bind();
    draw();
    return { close: () => { stop(); el.innerHTML = ''; } };
  }

  Object.assign(R, { frames, mount });
})(typeof module !== 'undefined' && module.exports ? module.exports : (globalThis.GDRecap = {}));
