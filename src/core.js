// Server-side table logic. Pure: takes the stored room + full game state and one request,
// returns the new room, full state and per-seat private hands. Runs in Node (tests) and Deno (edge function).
(function (C) {
  const NODE = typeof module !== 'undefined' && typeof require !== 'undefined';
  const GD = NODE ? require('./engine.js') : globalThis.GD;
  const BOT = NODE ? require('./bot.js') : globalThis.BOT;
  const RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
  const TIMERS = [0, 10, 15, 20, 30, 45, 60];
  const clone = x => JSON.parse(JSON.stringify(x));
  const LEVELS = ['medium', 'hard', 'expert'];
  const lvl = v => (LEVELS.includes(v) ? v : 'medium');
  const cleanName = v => String(v ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 16);
  const strip = x => { const c = clone({ ...x, prev: null, recaps: null }); delete c.prev; delete c.undoReq; delete c.recaps; delete c.paused; return c; };
  // put the table back to a take-back snapshot; recaps of hands that the take-back reopens are dropped
  const restore = (full, now) => {
    const g = { ...full.prev, host: full.host, botLevels: full.botLevels };
    g.recaps = (full.recaps || []).filter(r => r.hand < g.hand);
    g.turnAt = now;
    return g;
  };

  // The person who creates a table is its host and sits in seat 1 straight away.
  function newRoom(code, uid, name) {
    const seats = Array(8).fill(null);
    seats[0] = { uid, name: cleanName(name) };
    return { code, cfg: { n: 4, levels: [2, 2], decl: 0, host: uid, timer: 20, deal: 'balanced', trib: 'off' }, seats, pub: null };
  }

  // Public view of the game: everything except hands, the undo snapshot and tribute options.
  function publicView(full) {
    if (!full) return null;
    const p = clone(full);
    p.counts = Object.keys(full.hands).sort((a, b) => a - b).map(k => full.hands[k].length);
    delete p.hands; delete p.prev; delete p.rec; delete p.recaps; delete p._why;
    p.hasPrev = !!full.prev;
    p.recapHands = (full.recaps || []).map(r => r.hand);
    p.tribute = (full.tribute || []).map(t => {
      if (typeof t !== 'object') return t;
      const { opts, ...rest } = t; return { ...rest, choosing: !!opts };
    });
    return p;
  }
  function privateHands(full) {
    if (!full) return [];
    const out = [];
    for (let i = 0; i < full.n; i++) {
      const t = (full.tribute || []).find(x => typeof x === 'object' && x.from === i && !x.gave && x.opts);
      // a player who subbed out keeps seeing their seat's cards (the bot plays them)
      out.push({ seat: i, uid: (full.away && full.away[i]) || full.uids[i], cards: full.hands[i], opts: t ? t.opts : null });
    }
    return out;
  }

  // req: {action, ...}; returns {room, full, err}
  function handle(req, uid, room0, full0, now) {
    if (!uid) return { err: 'Not signed in.' };
    const room = room0 ? clone(room0) : null, full = full0 ? clone(full0) : null;
    const a = req.action;
    if (!room) return { err: 'Table not found. Check the code.' };
    const n = room.cfg.n;
    const mine = room.seats.map((s, i) => (s && s.uid === uid ? i : -1)).filter(i => i >= 0);
    const gameOn = !!full && full.phase !== 'over';
    const res = (r, f) => ({ room: r, full: f });
    const ownsSeat = seat => !!full && Number.isInteger(seat) && full.uids[seat] === uid;

    switch (a) {
      case 'sit': {
        const i = req.seat;
        if (full) return { err: 'A game is already running at this table.' };
        if (!Number.isInteger(i) || i < 0 || i >= n) return { err: 'No such seat.' };
        if (room.seats[i] && room.seats[i].uid !== uid) return { err: 'That seat is taken.' };
        mine.forEach(j => { room.seats[j] = null; });
        room.seats[i] = { uid, name: cleanName(req.name) };
        return res(room, full);
      }
      case 'stand':
        if (full) return { err: 'You cannot stand up during a game.' };
        mine.forEach(j => { room.seats[j] = null; });
        return res(room, full);
      case 'fill':
        if (full) return { err: 'A game is already running.' };
        for (let i = 0; i < n; i++) if (!room.seats[i]) room.seats[i] = { uid, name: 'Me ' + (i + 1) };
        return res(room, full);
      case 'addBots':
        if (full) return { err: 'A game is already running.' };
        if (!mine.length && room.cfg.host !== uid) return { err: 'Take a seat first.' };
        for (let i = 0; i < n; i++) if (!room.seats[i]) room.seats[i] = { uid: BOT.botUid(i), name: 'Bot ' + (i + 1), bot: true, level: lvl(req.level) };
        return res(room, full);
      case 'removeBot': {
        if (full) return { err: 'A game is already running.' };
        const i = req.seat;
        if (Number.isInteger(i) && room.seats[i] && BOT.isBot(room.seats[i].uid)) room.seats[i] = null;
        return res(room, full);
      }
      case 'botLevel': {
        if (full) return { err: 'A game is already running.' };
        const i = req.seat;
        if (Number.isInteger(i) && room.seats[i] && BOT.isBot(room.seats[i].uid)) room.seats[i].level = lvl(req.level);
        return res(room, full);
      }
      case 'rename':
        mine.forEach(j => { room.seats[j].name = cleanName(req.name); });
        return res(room, full);
      case 'cfg': {
        if (full) return { err: 'Setup is locked while a game is running.' };
        if (!mine.length && room.cfg.host !== uid) return { err: 'Take a seat to change the setup.' };
        const c = req.cfg || {};
        const nn = [4, 6, 8].includes(c.n) ? c.n : room.cfg.n;
        // 6 players can play as 3 teams of 2, 8 players as 4 teams of 2
        const nt = (c.teams === 3 || c.teams === 4) && nn === c.teams * 2 ? c.teams : 2;
        room.cfg = {
          n: nn,
          teams: nt,
          levels: Array.from({ length: nt }, (_, t) => (RANKS.includes(c.levels?.[t]) ? c.levels[t] : 2)),
          decl: Number.isInteger(c.decl) && c.decl >= 0 && c.decl < nt ? c.decl : 0,
          host: room.cfg.host || uid,
          timer: TIMERS.includes(c.timer) ? c.timer : room.cfg.timer,
          deal: c.deal === 'random' ? 'random' : 'balanced',
          trib: c.trib === 'on' || c.trib === 'place' ? c.trib : 'off',   // tribute is off unless the setup turns it on
        };
        for (let i = nn; i < 8; i++) room.seats[i] = null;
        return res(room, full);
      }
      case 'start': {
        if (gameOn) return { err: 'A game is already running.' };
        if (!mine.length) return { err: 'Take a seat first.' };
        const sv = room.seats.slice(0, n);
        if (sv.some(s => !s)) return { err: 'Every seat needs a player.' };
        const g = GD.newGame(sv.map((s, i) => s.name || 'Player ' + (i + 1)), sv.map(s => s.uid), room.cfg.levels, room.cfg.decl, room.cfg.timer, room.cfg.deal, room.cfg.trib, room.cfg.teams);
        g.host = sv.some(s => s.uid === room.cfg.host) ? room.cfg.host : sv[0].uid;
        g.botLevels = sv.map(s => (BOT.isBot(s.uid) ? lvl(s.level) : null));
        g.turnAt = now;
        return res(room, g);
      }
      case 'toLobby':
        if (!full || full.phase !== 'over') return { err: 'The game is not over yet.' };
        if (uid !== (full.host || room.cfg.host)) return { err: 'Only the host can start a new game.' };
        return res(room, null);
    }

    if (!full) return { err: 'No game is running.' };
    const seat = req.seat;
    const commit = () => { full.turnAt = now; return res(room, full); };
    const mySeat = full.uids.indexOf(uid);

    // reading the recaps never changes the game; only finished hands are ever in them
    if (a === 'getRecap') return { read: full.recaps || [] };
    // the host can switch the dealing method at any time; it applies from the next deal
    if (a === 'setDeal') {
      if (full.host !== uid) return { err: 'Only the host can change the deal.' };
      full.deal = req.deal === 'random' ? 'random' : 'balanced';
      room.cfg = { ...room.cfg, deal: full.deal };
      return res(room, full);
    }
    // the host can turn tribute on or off at any time; it applies from the next deal
    if (a === 'setTrib') {
      if (full.host !== uid) return { err: 'Only the host can change tribute.' };
      full.trib = req.trib === 'off' || req.trib === 'place' ? req.trib : 'on';
      room.cfg = { ...room.cfg, trib: full.trib };
      return res(room, full);
    }
    // a player who has to leave can hand their seat to an expert bot, and take it back later.
    // The bot plays the seat's cards; the player can no longer see them until they come back.
    if (a === 'subOut') {
      if (!ownsSeat(seat)) return { err: 'That is not your seat.' };
      if (full.phase === 'over') return { err: 'The game is over.' };
      full.away = { ...(full.away || {}), [seat]: uid };
      full.uids[seat] = BOT.botUid(seat);
      full.botLevels = full.botLevels || full.uids.map(() => null);
      full.botLevels[seat] = 'expert';
      delete full.prev; delete full.undoReq;
      if (full.host === uid && !full.uids.includes(uid)) {
        // the host left: the next person still at the table runs the game until the host comes back
        const next = full.uids.find(u => !BOT.isBot(u));
        if (next) { full.origHost = full.origHost || uid; full.host = next; }
      }
      if (!full.paused) full.turnAt = now;
      return res(room, full);
    }
    if (a === 'subIn') {
      if (!Number.isInteger(seat) || !full.away || full.away[seat] !== uid) return { err: 'That seat is not yours to take back.' };
      full.uids[seat] = uid;
      if (full.botLevels) full.botLevels[seat] = null;
      delete full.away[seat];
      if (full.origHost === uid) { full.host = uid; delete full.origHost; }
      delete full.prev; delete full.undoReq;
      if (!full.paused) full.turnAt = now;
      return res(room, full);
    }
    // anyone at the table can pause or resume; while paused, moves, bots and the timer all wait
    if (a === 'pause') {
      if (mySeat < 0) return { err: 'Only players can pause.' };
      if (full.paused) return { err: 'stale' };
      full.paused = { by: mySeat, at: now };
      return res(room, full);
    }
    if (a === 'resume') {
      if (mySeat < 0) return { err: 'Only players can resume.' };
      if (!full.paused) return { err: 'stale' };
      if (typeof full.turnAt === 'number') full.turnAt += now - full.paused.at;   // give back the paused time
      delete full.paused;
      return res(room, full);
    }
    if (full.paused) return { err: (a === 'botMove' || a === 'timeout') ? 'stale' : 'The game is paused. Tap Resume to keep playing.' };

    switch (a) {
      case 'play':
      case 'pass': {
        if (!ownsSeat(seat)) return { err: 'That is not your seat.' };
        if (full.undoReq) return { err: 'Paused while the host decides on a take-back.' };
        const before = strip(full);
        const err = a === 'play' ? GD.play(full, seat, Array.isArray(req.ids) ? req.ids.map(String) : []) : GD.pass(full, seat);
        if (err) return { err };
        full.prev = before; full.prevSeat = seat; full.timedOut = null;
        return commit();
      }
      case 'timeout': {
        if (!full.uids.includes(uid)) return { err: 'Only players can do that.' };
        if (full.phase !== 'play' || full.turn !== seat || full.undoReq) return { err: 'stale' };
        const secs = typeof full.timer === 'number' ? full.timer : 20;
        if (!secs) return { err: 'The timer is off.' };
        if (!full.log?.length && !full.last) return { err: 'No timer until the first play of the hand.' };
        if (now - (full.turnAt || 0) < secs * 1000 - 1500) return { err: 'stale' };
        const before = strip(full);
        const err = GD.timeout(full, seat);
        if (err) return { err };
        full.prev = before; full.prevSeat = seat; full.timedOut = seat;
        return commit();
      }
      case 'pay':
      case 'giveBack': {
        if (!ownsSeat(seat)) return { err: 'That is not your seat.' };
        const err = a === 'pay' ? GD.pay(full, seat, String(req.id)) : GD.giveBack(full, seat, String(req.id));
        if (err) return { err };
        delete full.prev; delete full.undoReq;
        return commit();
      }
      case 'askUndo': {
        if (!full.prev || full.undoReq || !ownsSeat(full.prevSeat)) return { err: 'Nothing to take back.' };
        if (full.host === uid) return res(room, restore(full, now));
        full.undoReq = { seat: full.prevSeat };
        return res(room, full);
      }
      case 'approveUndo': {
        if (full.host !== uid) return { err: 'Only the host can approve.' };
        if (!full.undoReq || !full.prev) return { err: 'Nothing to approve.' };
        return res(room, restore(full, now));
      }
      case 'denyUndo':
        if (full.host !== uid) return { err: 'Only the host can deny.' };
        delete full.undoReq;
        return commit();
      case 'botMove': {
        // any seated person's page nudges the server when a bot is due; the version check stops double moves
        if (!full.uids.includes(uid) && !Object.values(full.away || {}).includes(uid)) return { err: 'Only players can do that.' };
        if (req.ver !== room.ver || full.undoReq) return { err: 'stale' };
        if (!BOT.act(full)) return { err: 'stale' };
        return commit();
      }
      case 'nextHand':
        if (full.phase !== 'done' || full.undoReq) return { err: 'Not ready for the next hand.' };
        if (full.host !== uid) return { err: 'Only the host can deal the next hand.' };
        GD.nextHand(full); delete full.prev;
        return commit();
    }
    return { err: 'Unknown action.' };
  }

  Object.assign(C, { handle, newRoom, publicView, privateHands });
})(typeof module !== 'undefined' && module.exports ? module.exports : (globalThis.CORE = {}));
