// Simple bot player. Sees only its own hand and the public table.
(function (B) {
  const GD = typeof module !== 'undefined' && typeof require !== 'undefined' ? require('./engine.js') : globalThis.GD;
  const BOT_PREFIX = '00000000-0000-4000-8000-0000000000b';
  const isBot = uid => typeof uid === 'string' && uid.startsWith(BOT_PREFIX);
  const botUid = i => BOT_PREFIX + i;

  // Every reasonable combination the hand can make, each as a list of card ids.
  function candidates(hand, L) {
    const P = GD.P, out = [];
    const nat = {}, jok = { 16: [], 17: [] }, wild = [];
    hand.forEach(id => {
      const c = P(id);
      if (c.s === 'J') jok[c.r].push(id);
      else if (GD.isWild(c, L)) wild.push(id);
      else (nat[c.r] = nat[c.r] || []).push(id);
    });
    const ranks = Object.keys(nat).map(Number);
    const groups = ranks.map(r => ({ r, ids: nat[r] }));
    [16, 17].forEach(r => { if (jok[r].length) groups.push({ r, ids: jok[r], joker: true }); });
    for (const g of groups) {
      for (let n = 1; n <= Math.min(3, g.ids.length); n++) out.push({ ids: g.ids.slice(0, n), breaks: g.ids.length >= 4 && n < g.ids.length });
      if (!g.joker && g.ids.length >= 4) for (let n = 4; n <= g.ids.length; n++) out.push({ ids: g.ids.slice(0, n), bomb: true });
    }
    if (wild.length) out.push({ ids: [wild[0]], wild: true });
    // full houses
    for (const t of groups) for (const p of groups) {
      if (t === p || t.joker || t.ids.length < 3 || p.ids.length < 2) continue;
      if (p.joker && p.ids.length < 2) continue;
      out.push({ ids: [...t.ids.slice(0, 3), ...p.ids.slice(0, 2)], breaks: t.ids.length >= 4 || p.ids.length >= 4 });
    }
    // runs: straights, tubes (3 pairs), plates (2 triples), using natural cards only
    const has = (r, n) => (nat[r === 1 ? 14 : r] || []).length >= n;
    const take = (r, n) => nat[r === 1 ? 14 : r].slice(0, n);
    const runs = (len, w) => {
      for (let s = 1; s + len - 1 <= 14; s++) {
        const rs = Array.from({ length: len }, (_, k) => s + k);
        if (rs.every(r => has(r, w))) out.push({ ids: rs.flatMap(r => take(r, w)), breaks: rs.some(r => (nat[r === 1 ? 14 : r] || []).length >= 4) });
      }
    };
    runs(5, 1); runs(3, 2); runs(2, 3);
    // joker bomb
    if (jok[16].length + jok[17].length > 0) out.push({ ids: [...jok[16], ...jok[17]], kb: true });
    return out;
  }

  // Choose a play for `seat` (or null to pass). Uses only the bot's own hand, the table and card counts.
  // level 'medium' plays its own hand well; 'hard' also plays for its team (feeds a teammate who is
  // nearly out, avoids handing an opponent the shape they can go out on, and blocks opponents harder).
  function decide(S, seat, level) {
    BOSS = null;
    if (level === 'expert') return decideExpert(S, seat);
    if (level === 'hard') return decideHard(S, seat);
    return decideMedium(S, seat);
  }
  function decideMedium(S, seat) {
    const hand = S.hands[seat], L = S.L, n = S.n;
    const table = S.last ? S.last.c : null;
    const team = i => GD.team(i, S.teams);
    const cands = candidates(hand, L)
      .map(x => ({ ...x, c: GD.choose(x.ids, L, table, n) }))
      .filter(x => x.c);
    if (!cands.length) return null;
    const cost = x => (x.c.p ? 1000 + x.c.p * 10 + x.c.v : 0) + (x.breaks ? 300 : 0) + (x.wild ? 200 : 0) + x.c.v;
    if (!table) {
      // leading: get rid of the lowest cards first, preferring bigger shapes at the same low rank
      const plain = cands.filter(x => !x.c.p);
      const pool = plain.length ? plain : cands;
      pool.sort((a, b) => (cost(a) - cost(b)) || (b.ids.length - a.ids.length));
      const lowV = pool[0].c.v;
      const same = pool.filter(x => x.c.v <= lowV + 1 && !x.breaks && !x.wild).sort((a, b) => b.ids.length - a.ids.length);
      return (same[0] || pool[0]).ids;
    }
    const partnerOnTable = team(S.last.seat) === team(seat);
    if (partnerOnTable) {
      // don't beat a teammate unless it finishes our hand
      const out = cands.find(x => x.ids.length === hand.length);
      return out ? out.ids : null;
    }
    const plain = cands.filter(x => !x.c.p).sort((a, b) => cost(a) - cost(b));
    if (plain.length && !(plain[0].breaks && plain[0].c.v >= 14 && hand.length > 8)) return plain[0].ids;
    // bomb only when the opponent is close to going out, or we are
    const oppCards = S.hands[S.last.seat].length;
    const bombs = cands.filter(x => x.c.p).sort((a, b) => cost(a) - cost(b));
    if (bombs.length && (oppCards <= 10 || hand.length <= 8 || bombs[0].ids.length === hand.length)) return bombs[0].ids;
    return null;
  }

  function decideHard(S, seat) {
    const hand = S.hands[seat], L = S.L, n = S.n, team = i => GD.team(i, S.teams);
    const table = S.last ? S.last.c : null;
    const live = i => S.hands[i].length > 0;
    const mates = [], opps = [];
    for (let i = 0; i < n; i++) if (i !== seat && live(i)) (team(i) === team(seat) ? mates : opps).push(i);
    const mateMin = mates.length ? Math.min(...mates.map(i => S.hands[i].length)) : 99;
    // tuned in bot-vs-bot games: feed only a teammate on their last card; guard against opponents on 1 card
    // (or 1-2 cards in 4-player games, where only one opponent sits between partners)
    const SAFE_MAX = n === 4 ? 2 : 1, FEED_MAX = 1;
    const oppSizes = new Set(opps.map(i => S.hands[i].length).filter(k => k <= SAFE_MAX));
    const cands = candidates(hand, L).map(x => ({ ...x, c: GD.choose(x.ids, L, table, n) })).filter(x => x.c);
    if (!cands.length) return null;
    const cost = x => (x.c.p ? 1000 + x.c.p * 10 + x.c.v : 0) + (x.breaks ? 300 : 0) + (x.wild ? 200 : 0) + x.c.v;
    const finishing = cands.find(x => x.ids.length === hand.length);
    if (finishing) return finishing.ids;                       // going out always comes first
    const simple = x => !x.c.p && ['1', '2', '3'].includes(x.c.t);
    if (!table) {
      // a teammate is on their last card: lead our lowest single so they can go out
      if (mateMin <= FEED_MAX) {
        const feed = cands.filter(x => simple(x) && x.ids.length === mateMin).sort((a, b) => a.c.v - b.c.v || (a.breaks - b.breaks));
        if (feed.length) return feed[0].ids;
      }
      // don't lead a shape an opponent could go out on
      const plain = cands.filter(x => !x.c.p);
      const safe = plain.filter(x => !(oppSizes.has(x.ids.length) && simple(x)));
      if (safe.length) {
        safe.sort((a, b) => (cost(a) - cost(b)) || (b.ids.length - a.ids.length));
        const lowV = safe[0].c.v;
        const same = safe.filter(x => x.c.v <= lowV + 1 && !x.breaks && !x.wild).sort((a, b) => b.ids.length - a.ids.length);
        return (same[0] || safe[0]).ids;
      }
      // only risky shapes left: lead the highest one so it is hard to beat
      const pool = (plain.length ? plain : cands).sort((a, b) => b.c.v - a.c.v);
      return pool[0].ids;
    }
    const lastSeat = S.last.seat;
    if (team(lastSeat) === team(seat)) return null;            // never take a trick from a teammate
    // the player who just played is close to going out: beat it, even breaking pairs or bombing
    const threat = S.hands[lastSeat].length <= 3 && !mates.some(i => S.hands[i].length < S.hands[lastSeat].length);
    const plain = cands.filter(x => !x.c.p).sort((a, b) => cost(a) - cost(b));
    if (threat) {
      if (plain.length) return plain[0].ids;
      const bombs = cands.filter(x => x.c.p).sort((a, b) => cost(a) - cost(b));
      if (bombs.length) return bombs[0].ids;
      return null;
    }
    // a teammate is nearly out and could win the lead after us: take tricks cheaply so we can feed them
    if (plain.length && !(plain[0].breaks && plain[0].c.v >= 14 && hand.length > 8)) return plain[0].ids;
    const oppCards = S.hands[lastSeat].length;
    const bombs = cands.filter(x => x.c.p).sort((a, b) => cost(a) - cost(b));
    if (bombs.length && (oppCards <= 10 || hand.length <= 8 || mateMin <= 3)) return bombs[0].ids;
    return null;
  }


  // ================= Expert =================
  // Plans the whole hand: splits it into the fewest, strongest combinations (using wild hearts to build
  // bombs or fill runs), sheds weak combinations early, keeps bombs and big jokers for control,
  // blocks opponents who are close to going out, and feeds or protects a teammate.
  const EX = {
    // tunable weights (set by bot-vs-bot testing)
    GROUP: 10, PASS_T: 0, THREAT_T: 9, BLOCK_N: 4, FEED_MAX: 1, ENDGAME: 3, LOWSINGLE: 1.2,
    PRO_LEAD: 0, PRO_BOMB: 0, SUPPORT: 0, MEMORY: 0, MEM_BONUS: 3, LEADV: 0, BOMBV: 10, SMART_BACK: 1,
  };
  const strOf = v => (v >= 10 ? (v - 9) * 1.2 : 0);
  // card memory: for the decision being made, which singles/pairs/triples can no longer be beaten
  // (only bombs could top them), worked out from cards everyone has seen played
  let BOSS = null;
  let CUR = EX; // weights for the decision being made (lets testing compare settings seat by seat)
  function groupCost(g) {
    if (BOSS && ['1', '2', '3'].includes(g.t) && BOSS(g.v, g.n)) return CUR.GROUP - strOf(g.v) - CUR.MEM_BONUS - (g.t === '1' && g.v <= 7 ? 0 : 0);
    switch (g.t) {
      case 'kb': return -CUR.BOMBV - 10;
      case 'sf': return -CUR.BOMBV - 3;
      case 'bomb': return -CUR.BOMBV - (g.n - 4) * 1.5 - (g.v - 8) * 0.2;
      case '1': return CUR.GROUP - strOf(g.v) + (g.v <= 7 ? CUR.LOWSINGLE : 0);
      case '2': case '3': return CUR.GROUP - strOf(g.v);
      case 'fh': return CUR.GROUP - strOf(g.v) * 0.6;
      default: return CUR.GROUP - Math.max(0, g.top - 10) * 0.8; // st, tube, plate
    }
  }

  // Split a hand into combinations. Returns {groups:[{t,n,v,top?,ids}], cost}.
  function decompose(hand, L, nPlayers) {
    const P = GD.P, ov = GD.ov;
    const nat = {}, wild = [], jok = [];
    for (const id of hand) {
      const c = P(id);
      if (c.s === 'J') jok.push(id);
      else if (GD.isWild(c, L)) wild.push(id);
      else (nat[c.r] = nat[c.r] || []).push(id);
    }
    const R = r => (r === 1 ? 14 : r);
    let best = null, nodes = 0;
    const finish = (natM, wl, runs) => {
      // base groups by count
      let gs = [];
      for (const r in natM) {
        const ids = natM[r]; if (!ids.length) continue;
        const v = ov(+r, L), n = ids.length;
        gs.push({ t: n >= 4 ? 'bomb' : String(n), n, v, ids: ids.slice() });
      }
      // jokers: a full set is a joker bomb, otherwise each is a single (big jokers win tricks alone)
      if (jok.length === nPlayers) gs.push({ t: 'kb', n: jok.length, v: 99, ids: jok.slice() });
      else jok.forEach(id => gs.push({ t: '1', n: 1, v: P(id).r, ids: [id] }));
      // wilds: each goes where it helps most (grow a bomb, make a triple a bomb, a pair a triple...) or stays a single
      for (const w of wl) {
        let bestI = -1, bestGain = strOf(15) * 0 ; // keeping it as a single
        const asSingle = CUR.GROUP - strOf(15);
        gs.forEach((g, i) => {
          if (!['1', '2', '3', 'bomb'].includes(g.t) || g.v > 15) return;
          const before = groupCost(g);
          const nn = g.n + 1, ng = { t: nn >= 4 ? 'bomb' : String(nn), n: nn, v: g.v };
          const gain = before - groupCost(ng) - asSingle; // compare with leaving the wild as its own single
          if (gain > bestGain) { bestGain = gain; bestI = i; }
        });
        if (bestI >= 0) { const g = gs[bestI]; g.n++; g.ids = [...g.ids, w]; g.t = g.n >= 4 ? 'bomb' : String(g.n); }
        else gs.push({ t: '1', n: 1, v: 15, ids: [w] });
      }
      // full houses: lowest triples take lowest pairs (never break a high pair for it)
      const tr = gs.filter(g => g.t === '3' && g.v < 16).sort((a, b) => a.v - b.v);
      const pr = gs.filter(g => g.t === '2' && g.v < 14).sort((a, b) => a.v - b.v);
      for (const t of tr) {
        const p = pr.shift(); if (!p) break;
        t.t = 'fh'; t.n = 5; t.ids = [...t.ids, ...p.ids]; gs = gs.filter(g => g !== p);
      }
      gs = gs.concat(runs);
      const cost = gs.reduce((a, g) => a + groupCost(g), 0);
      if (!best || cost < best.cost) best = { groups: gs, cost };
    };
    // try taking runs (straight flushes, straights, tubes, plates), filling gaps with wilds
    const rec = (natM, wl, runs, depth, minKey) => {
      nodes++;
      finish(natM, wl, runs);
      if (depth >= 3 || nodes > 160) return;
      const tries = [];
      const take = (len, w, s, suit) => {
        const rs = Array.from({ length: len }, (_, k) => s + k);
        let need = 0;
        for (const r of rs) { const have = (natM[R(r)] || []).filter(id => !suit || id[1] === suit).length; need += Math.max(0, w - have); }
        if (need > wl.length) return;
        tries.push({ len, w, s, suit, need, rs });
      };
      for (let s = 1; s <= 10; s++) { take(5, 1, s, null); for (const su of ['S', 'H', 'C', 'D']) take(5, 1, s, su); }
      for (let s = 1; s <= 12; s++) take(3, 2, s, null);
      for (let s = 1; s <= 13; s++) take(2, 3, s, null);
      tries.forEach((x, k) => {
        const key = k; if (key < minKey) return;
        // build the run
        const m = {}; for (const r in natM) m[r] = natM[r].slice();
        const ids = []; let wl2 = wl.slice();
        for (const r of x.rs) {
          const arr = m[R(r)] || [];
          let got = 0;
          for (let i = arr.length - 1; i >= 0 && got < x.w; i--) { if (!x.suit || arr[i][1] === x.suit) { ids.push(arr[i]); arr.splice(i, 1); got++; } }
          m[R(r)] = arr;
          while (got < x.w) { ids.push(wl2.pop()); got++; }
        }
        const t = x.suit ? 'sf' : x.len === 5 ? 'st' : x.w === 2 ? 'tube' : 'plate';
        rec(m, wl2, [...runs, { t, n: ids.length, v: x.s, top: x.s + x.len - 1, ids }], depth + 1, k);
      });
    };
    rec(nat, wild, [], 0, 0);
    return best;
  }

  function expertCands(hand, L, D) {
    const P = GD.P, seen = new Set(), out = [];
    const add = (ids, extra) => { const k = ids.slice().sort().join(','); if (seen.has(k)) return; seen.add(k); out.push({ ids, ...extra }); };
    D.groups.forEach(g => add(g.ids, { planned: true }));
    candidates(hand, L).forEach(x => add(x.ids, {}));
    // wild-aided sets: single/pair/triple/bomb of a rank plus wild hearts
    const wild = hand.filter(id => GD.isWild(P(id), L));
    if (wild.length) {
      const nat = {};
      hand.forEach(id => { const c = P(id); if (c.s !== 'J' && !GD.isWild(c, L)) (nat[c.r] = nat[c.r] || []).push(id); });
      for (const r in nat) for (let k = 1; k <= nat[r].length; k++) for (let w = 1; w <= wild.length; w++) add([...nat[r].slice(0, k), ...wild.slice(0, w)], {});
    }
    return out;
  }

  function decideExpert(S, seat) {
    const X = S._exTune && S._exTune[seat] ? { ...EX, ...S._exTune[seat] } : EX;
    CUR = X;
    const hand = S.hands[seat], L = S.L, n = S.n, team = i => GD.team(i, S.teams);
    const table = S.last ? S.last.c : null;
    BOSS = null;
    if (X.MEMORY && S.rec) {
      // copies of each value still unseen by this bot: full deck minus cards played this hand minus own hand
      const decks = n / 2, unseen = {};
      for (let r = 2; r <= 14; r++) unseen[GD.ov(r, L)] = (unseen[GD.ov(r, L)] || 0) + 4 * decks;
      unseen[15] -= decks; unseen[16] = decks; unseen[17] = decks; unseen.w = 2 * 0 + decks; // wild hearts
      const seen = id => { const c = GD.P(id); if (GD.isWild(c, L)) unseen.w--; else unseen[c.s === 'J' ? c.r : GD.ov(c.r, L)]--; };
      for (const m of S.rec.moves) if (m.t === 'play') m.ids.forEach(seen);
      hand.forEach(seen);
      BOSS = (v, k) => {
        if (v >= 17) return true;
        for (let u = v + 1; u <= 17; u++) if ((unseen[u] || 0) + (u <= 15 ? Math.max(0, unseen.w) : 0) >= k) return false;
        return true;
      };
    }
    const D = decompose(hand, L, n);
    const live = i => S.hands[i].length > 0;
    const mates = [], opps = [];
    for (let i = 0; i < n; i++) if (i !== seat && live(i)) (team(i) === team(seat) ? mates : opps).push(i);
    const mateMin = mates.length ? Math.min(...mates.map(i => S.hands[i].length)) : 99;
    const oppMin = opps.length ? Math.min(...opps.map(i => S.hands[i].length)) : 99;
    const cands = expertCands(hand, L, D).map(x => ({ ...x, c: GD.choose(x.ids, L, table, n) })).filter(x => x.c);
    if (!cands.length) return null;
    const finishing = cands.find(x => x.ids.length === hand.length);
    if (finishing) return finishing.ids;
    // how much worse the rest of the hand gets after playing x (negative = good: a weak group is gone)
    const delta = x => {
      const rest = hand.filter(id => !x.ids.includes(id));
      return decompose(rest, L, n).cost - D.cost;
    };
    const nonBomb = D.groups.filter(g => !['bomb', 'sf', 'kb'].includes(g.t));
    const bombs = D.groups.length - nonBomb.length;
    const endgame = bombs >= 1 && nonBomb.length <= X.ENDGAME;   // bombs can win the lead enough times to go out

    if (!table) {
      // feed a teammate who is on their last card
      if (mateMin <= X.FEED_MAX) {
        const feed = cands.filter(x => !x.c.p && x.ids.length === mateMin).map(x => ({ x, d: delta(x) })).sort((a, b) => a.x.c.v - b.x.c.v || a.d - b.d);
        if (feed.length) return feed[0].x.ids;
      }
      // lead a planned weak group; avoid shapes an opponent could go out on
      const danger = new Set(opps.map(i => S.hands[i].length).filter(k => k <= 3));
      const risky = g => ['1', '2', '3'].includes(g.t) && danger.has(g.n);
      let pool = nonBomb.filter(g => !risky(g));
      // experts' endgame table: what to lead against an opponent's remaining card count
      if (X.PRO_LEAD && oppMin <= 10) {
        const want = { 10: ['2'], 9: ['1'], 8: ['st', 'fh'], 7: ['st', 'fh'], 6: ['3', 'fh', 'st', 'tube', 'plate'], 5: ['2'] }[oppMin];
        if (want) { const pick = pool.filter(g => want.includes(g.t)); if (pick.length) pool = pick; }
      }
      if (!pool.length) pool = nonBomb.slice().sort((a, b) => b.v - a.v).slice(0, 1);   // only risky ones: lead the highest
      if (!pool.length) pool = D.groups.slice().sort((a, b) => groupCost(b) - groupCost(a)); // only bombs left
      // weakest first; among similar weakness shed more cards
      pool.sort((a, b) => (groupCost(b) - groupCost(a)) || (b.n - a.n));
      if (endgame) {
        // keep control: lead the strongest non-bomb first if it is likely to hold, otherwise the weakest
        const ctrl = pool.filter(g => groupCost(g) <= X.GROUP - 5);
        if (ctrl.length) return ctrl[0].ids;
      }
      return pool[0].ids;
    }

    const lastSeat = S.last.seat;
    if (team(lastSeat) === team(seat)) {
      // a teammate holds the trick: only take it if that leaves us one group from going out
      const best = cands.filter(x => !x.c.p).map(x => ({ x, d: delta(x) })).sort((a, b) => a.d - b.d)[0];
      if (best) {
        const rest = hand.filter(id => !best.x.ids.includes(id));
        if (decompose(rest, L, n).groups.length <= 1 && S.hands[lastSeat].length > 3) return best.x.ids;
      }
      return null;
    }
    const lastN = S.hands[lastSeat].length;
    let threat = lastN <= 5 || oppMin <= 3;
    // experts: bomb an opponent left with 5-7 cards (or 3 or fewer), never one with exactly 4
    let bombOK = null;
    if (X.PRO_BOMB) { threat = lastN <= 7 || oppMin <= 3; bombOK = (lastN <= 3 || (lastN >= 5 && lastN <= 7)) && lastN !== 4; }
    // support: a teammate is close to going out and we are not, so win the lead for them
    if (X.SUPPORT && mateMin <= 5 && mateMin < hand.length) { threat = true; if (bombOK === false) bombOK = true; }
    // winning the lead is worth something: it lets us play one of our own combinations.
    // Rough chance this answer holds the trick: high cards and bombs usually do, low ones rarely,
    // and the more players still to act after us, the lower it is.
    const after = opps.length + mates.length;
    const holdChance = c => {
      if (c.p) return 0.85;
      const top = ['st', 'tube', 'plate'].includes(c.t) ? c.v + (c.t === 'st' ? 4 : c.t === 'tube' ? 2 : 1) : c.v;
      return Math.max(0, Math.min(1, (top - 10) / 6)) * (3 / Math.max(3, after));
    };
    const leadWorth = X.LEADV * Math.min(1, Math.max(0, D.groups.length - 1) / 3);
    // bombs are kept whole when planning the hand (BOMBV), but spending one is judged at the normal price
    const bombRefund = x => (x.c.p ? X.BOMBV - 6 : 0);
    const scored = cands.map(x => ({ x, d: delta(x) - bombRefund(x) - leadWorth * holdChance(x.c) }));
    let limit = X.PASS_T;
    if (endgame) limit = X.THREAT_T + 4;
    else if (threat) limit = X.THREAT_T;
    else if (hand.length <= 10) limit = 2;
    const ok = scored.filter(s => s.d <= limit && (!s.x.c.p || (bombOK === null ? (threat || endgame || hand.length <= 8) : (bombOK || endgame))));
    if (!ok.length) return null;
    // blocking: an opponent is close to going out -> play our highest acceptable answer, not the cheapest
    if (oppMin <= X.BLOCK_N && !ok[0].x.c.p) {
      const plain = ok.filter(s => !s.x.c.p).sort((a, b) => b.x.c.v - a.x.c.v || a.d - b.d);
      if (plain.length) return plain[0].x.ids;
    }
    ok.sort((a, b) => a.d - b.d || a.x.c.v - b.x.c.v);
    // prefer a plain answer over a bomb when both are acceptable
    const plain = ok.filter(s => !s.x.c.p);
    return (plain[0] || ok[0]).x.ids;
  }

  // Apply every pending bot action that is due right now. Returns true if anything changed.
  function act(S) {
    let changed = false;
    if (S.phase === 'return') {
      for (const t of S.tribute) {
        if (typeof t !== 'object') continue;
        if (!t.gave && isBot(S.uids[t.from])) { GD.pay(S, t.from, t.opts[0]); changed = true; }
      }
      for (const t of S.tribute) {
        if (typeof t !== 'object') continue;
        if (t.gave && !t.back && isBot(S.uids[t.to])) {
          const r = GD.sortHand(GD.returnable(S, t.to), S.L);
          let pick = r[r.length - 1];
          const lv = (S.botLevels || [])[t.to];
          const X = S._exTune && S._exTune[t.to] ? { ...EX, ...S._exTune[t.to] } : EX;
          if (lv === 'expert' && X.SMART_BACK) {
            // give back the card whose loss hurts our hand plan least (never a bomb piece if avoidable)
            CUR = X;
            const h = S.hands[t.to];
            let best = Infinity;
            for (const id of new Set(r)) {
              const c = decompose(h.filter(x => x !== id), S.L, S.n).cost + GD.ov(GD.P(id).r, S.L) * 0.01;
              if (c < best) { best = c; pick = id; }
            }
          }
          GD.giveBack(S, t.to, pick); changed = true;
        }
      }
      return changed;
    }
    if (S.phase === 'play' && isBot(S.uids[S.turn])) {
      const seat = S.turn, ids = decide(S, seat, (S.botLevels || [])[seat] || 'medium');
      let err = ids ? GD.play(S, seat, ids) : (S.last ? GD.pass(S, seat) : 'lead');
      if (err) {   // safety net: lowest single, or pass
        err = S.last ? GD.pass(S, seat) : GD.play(S, seat, [GD.sortHand(S.hands[seat], S.L).pop()]);
      }
      return !err;
    }
    return false;
  }

  Object.assign(B, { isBot, botUid, decide, act, candidates, decompose, EX });
})(typeof module !== 'undefined' && module.exports ? module.exports : (globalThis.BOT = {}));
