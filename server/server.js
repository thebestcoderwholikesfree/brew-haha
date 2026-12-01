'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');
/* ============================ constants ============================ */
const W = 960, MAX_PLAYERS = 4, TICK_MS = 33, SPEED = 215, COLD_T = 10;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = (a, b) => a + Math.random() * (b - a);
const pick = a => a[Math.floor(Math.random() * a.length)];
const COLORS = ['#ff6b6b', '#5ec2ff', '#7dff8a', '#ffd54a'];
const MILKS = {
  whole:  { icon: '🥛', label: 'Whole' },
  oat:    { icon: '🌾', label: 'Oat' },
  almond: { icon: '🥜', label: 'Almond' },
  soy:    { icon: '🌱', label: 'Soy' }
};
const MILK_IDS = Object.keys(MILKS);
const PLANT = ['oat', 'almond', 'soy'];
const BEANS_ICON = '🌰';
const BEAN_CRATE = 10, MILK_CRATE = 6;
/* difficulty: pat = customer patience, spawn = time between customers,
   event = time between chaos events, hearts = lives, pay = money multiplier */
const DIFFS = {
  chill:  { pat: 1.4, spawn: 1.35, event: 1.5, hearts: 5, pay: 1 },
  normal: { pat: 1,   spawn: 1,    event: 1,   hearts: 5, pay: 1 },
  chaos:  { pat: .7,  spawn: .7,   event: .6,  hearts: 3, pay: 1.5 }
};
const RECIPES = {
  espresso:   { E: 1 },
  double:     { E: 2 },
  latte:      { E: 1, milk: 1 },
  mocha:      { E: 1, S: 1, milk: 1 },
  icedLatte:  { E: 1, I: 1, milk: 1 },
  americano:  { E: 1, I: 1 },
  sweet:      { E: 1, S: 1 },
  syrupBomb:  { E: 1, S: 2 },
  sugarMocha: { E: 1, S: 2, milk: 1 }
};
const HOT = ['espresso', 'double', 'latte', 'mocha', 'sweet'];
const ANY = Object.keys(RECIPES).filter(k => k !== 'syrupBomb' && k !== 'sugarMocha');
/* ============================ helpers ============================ */
function iconsFromParts(E, milk, S, I) {
  return '☕'.repeat(E) + (milk ? MILKS[milk].icon : '') + '🍯'.repeat(S) + '🧊'.repeat(I);
}
const needIcons = n => n.kind === 'pastry' ? '🥐'
  : iconsFromParts(RECIPES[n.r].E || 0, n.milk, RECIPES[n.r].S || 0, RECIPES[n.r].I || 0);
const newCup = () => ({ type: 'cup', E: 0, S: 0, I: 0, milk: null, t0: null });
const cupTotal = c => c.E + c.S + c.I + (c.milk ? 1 : 0);
function matches(c, n, ignoreMilk) {
  const r = RECIPES[n.r];
  return c.E === (r.E || 0) && c.S === (r.S || 0) && c.I === (r.I || 0) &&
    (ignoreMilk || (c.milk || null) === (n.milk || null));
}
const mkDrink = (r, pool) => ({ kind: 'drink', r, milk: RECIPES[r].milk ? pick(pool || MILK_IDS) : null, done: false });
const mkPastry = () => ({ kind: 'pastry', done: false });
/* ============================ customers ============================ */
const TYPES = [
  { id: 'gus', name: 'Grandpa Gus', emoji: '👴', from: 0, pat: 1.3, drain: 1,
    lines: ["Back in my day coffee cost a nickel.", "Is it ready? I'm 94 and counting.", "I've aged three years waiting."],
    wrong: "This isn't what I asked for, sonny!", thanks: "Hmph. Adequate.",
    gen: () => [mkDrink(pick(['espresso', 'latte', 'latte', 'mocha']), ['whole', 'whole', 'oat'])] },
  { id: 'madge', name: 'Manager Madge', emoji: '😤', from: 0, pat: .6, drain: 1,
    lines: ["I'd like to speak to the MANAGER.", "Do you KNOW who I am?! (nobody does)", "Writing a review. In ALL CAPS."],
    wrong: "This is NOT what I ordered!!", thanks: "Fine. Don't make me come back.",
    gen: () => [mkDrink(pick(HOT))] },
  { id: 'sally', name: 'Sugar Sally', emoji: '🍬', from: 10, pat: .9, drain: 1,
    lines: ["Is there ANY syrup in this city?!", "MORE SYRUP. I can't taste colors!", "My teeth demand tribute."],
    wrong: "WHERE. IS. THE. SUGAR.", thanks: "I CAN SEE SOUNDS!",
    gen: () => [mkDrink(pick(['syrupBomb', 'sugarMocha']))] },
  { id: 'dog', name: 'Sir Barksalot', emoji: '🐶', from: 20, pat: .9, drain: 1,
    lines: ["Woof. (Translation: croissant. Now.)", "Bork bork. (Where is my croissant?)", "AWOOOOO!"],
    wrong: "*sad confused bork*", thanks: "*happy bork*",
    gen: () => [mkPastry()] },
  { id: 'moo', name: 'Dairy Dave', emoji: '🐮', from: 25, pat: 1, drain: 1,
    lines: ["Moooo. (Whole milk only, pal.)", "Moo? (Where's the real milk?)", "MOOOOOO!! (Hurry!)"],
    wrong: "That's not MOO-ilk!", thanks: "Moo-velous.",
    gen: () => [mkDrink(pick(['latte', 'mocha', 'icedLatte']), ['whole'])] },
  { id: 'vlad', name: 'Vlad', emoji: '🧛', from: 30, pat: 1, drain: 1,
    lines: ["Make it darker. DARKER.", "I like my coffee like my soul.", "The sun is coming up, hurry!"],
    wrong: "This is far too... light.", thanks: "Delightfully bleak.",
    gen: () => [mkDrink('double')] },
  { id: 'vince', name: 'Vegan Vince', emoji: '🌱', from: 40, pat: 1, drain: 1,
    lines: ["Is there DAIRY in that?! Think of the cows!", "I can smell whole milk from here.", "Plant milk ONLY. I'm writing 'oat' on your forehead."],
    wrong: "That's not what I ordered!", thanks: "Acceptable. Spare the cows.",
    gen: () => [mkDrink(pick(['latte', 'mocha', 'icedLatte']), PLANT)] },
  { id: 'nora', name: 'Nutty Nora', emoji: '🐿️', from: 50, pat: 1, drain: 1,
    lines: ["Almond. Only almond. ALMOND.", "I stored my nuts for THIS?", "Out of almond? I'll scream."],
    wrong: "Do I LOOK like a soy person?!", thanks: "Nutty perfection.",
    gen: () => [mkDrink(pick(['latte', 'mocha', 'icedLatte']), ['almond'])] },
  { id: 'carl', name: 'Cold Carl', emoji: '🥶', from: 55, pat: 1, drain: 1, cold: true,
    lines: ["My coffee is ALWAYS lukewarm here.", "Serve it HOT. Fresh, or I walk.", "I can feel it getting colder..."],
    wrong: "It's LUKEWARM! Ugh!", thanks: "Finally... warmth.",
    gen: () => [mkDrink(pick(HOT))] },
  { id: 'ivy', name: 'Influencer Ivy', emoji: '🤳', from: 70, pat: 1.5, drain: 1,
    lines: ["This café isn't aesthetic enough.", "I need a drink AND a pastry for the 'gram.", "My followers are WAITING."],
    wrong: "Ew, that's not photogenic.", thanks: "Slay! Posting now 📸",
    gen: () => [mkDrink(pick(['icedLatte', 'americano'])), mkPastry()] },
  { id: 'gary', name: 'Gary the Ghost', emoji: '👻', from: 85, pat: 1.3, drain: .7, ghost: true,
    lines: ["Boooo... where's my drink?", "I've been waiting since 1887...", "OooOoo, hurry, I'm fading!"],
    wrong: "Boo-urns. Wrong order.", thanks: "Ooooh, spooky good.",
    gen: () => [mkDrink(pick(ANY))] },
  { id: 'tina', name: 'Time-Traveler Tina', emoji: '⏳', from: 100, pat: 1.1, drain: 1, swap: true,
    lines: ["I already know how this ends. Coffee.", "Actually, I changed my mind. (Always do.)", "In the future you're faster, FYI."],
    wrong: "That's not the timeline I remember!", thanks: "Yep. Same as the timeline.",
    gen: () => [mkDrink(pick(ANY))] }
];
const RAGE = ["1 STAR!!", "I'm telling EVERYONE.", "Worst café EVER!", "I'm going to Starbunks!", "Unbelievable!"];
/* ============================ layout ============================ */
const STATIONS = [];
STATIONS.push({ id: 'counter', kind: 'counter', x: 0, y: 176, w: W, h: 40 });
STATIONS.push({ id: 'cups', kind: 'cups', x: 10, y: 560, w: 80, h: 80, label: 'Cups', icon: '🥤', color: '#7b8a96' });
STATIONS.push({ id: 'E', kind: 'beans', x: 100, y: 560, w: 110, h: 80, label: 'Espresso', icon: '☕', color: '#6b3f23', fix: true, cdMax: .9, cap: 14, stock: 8 });
MILK_IDS.forEach((m, i) => STATIONS.push({
  id: 'm_' + m, kind: 'milk', milk: m, x: 225 + i * 80, y: 560, w: 76, h: 80,
  label: MILKS[m].label, icon: MILKS[m].icon, color: '#8fb3cf', fix: true, cdMax: .35, cap: 8, stock: 4
}));
STATIONS.push({ id: 'S', kind: 'ing', x: 552, y: 560, w: 80, h: 80, label: 'Syrup', icon: '🍯', color: '#c98a1b', fix: true, cdMax: .35 });
STATIONS.push({ id: 'I', kind: 'ing', x: 642, y: 560, w: 80, h: 80, label: 'Ice', icon: '🧊', color: '#4aa3c7', fix: true, cdMax: .35 });
STATIONS.push({ id: 'P', kind: 'pastry', x: 732, y: 560, w: 90, h: 80, label: 'Pastries', icon: '🥐', color: '#c46f3b', fix: true, cdMax: 0 });
STATIONS.push({ id: 'trash', kind: 'trash', x: 832, y: 560, w: 100, h: 80, label: 'Trash', icon: '🗑️', color: '#555a60' });
['beans', ...MILK_IDS].forEach((it, i) => STATIONS.push({
  id: 'sh_' + it, kind: 'shelf', item: it, x: 0, y: 250 + i * 58, w: 68, h: 52,
  label: it === 'beans' ? 'Beans' : MILKS[it].label,
  icon: it === 'beans' ? BEANS_ICON : MILKS[it].icon, color: '#8a6a4a'
}));
const LAYOUT = STATIONS.map(({ stock, ...rest }) => rest);
/* ============================ game ============================ */
class Game {
  constructor(members, diffId) {
    this.diffId = DIFFS[diffId] ? diffId : 'normal';
    this.diff = DIFFS[this.diffId];
    this.time = 0; this.score = 0; this.hearts = this.diff.hearts; this.maxHearts = this.diff.hearts;
    this.combo = 0; this.happy = 0; this.served = 0;
    this.customers = []; this.puddles = []; this.raccoons = []; this.ev = [];
    this.cid = 1; this.rid = 1;
    this.spawnT = 1.5; this.eventT = 20 * this.diff.event; this.rushT = 0; this.dark = 0; this.over = false;
    this.last = Date.now();
    // canBreak remembers which stations can break (fix is used as the repair progress 0..1)
    this.st = STATIONS.map(s => ({ ...s, canBreak: !!s.fix, cd: 0, broken: false, fix: 0 }));
    this.players = members.map((m, i) => ({
      id: m.id, name: m.name, color: m.color,
      in: { u: 0, d: 0, l: 0, r: 0, a: 0 }, act: false,
      x: 300 + i * 120, y: 400, vx: 0, vy: 0, held: null, stun: 0, say: '', sayT: 0, face: 1
    }));
  }
  /* ---- events to clients ---- */
  sfx(n, to) { this.ev.push({ e: 'sfx', n, to }); }
  fl(x, y, text, color = '#fff', size = 20) { this.ev.push({ e: 'fl', x, y, text, color, size }); }
  banner(text, sub = '') { this.ev.push({ e: 'banner', text, sub }); }
  deny(p, t) { p.say = t; p.sayT = 1.3; this.sfx('bad', p.id); }
  /* ---- input ---- */
  input(id, m) {
    const p = this.players.find(q => q.id === id); if (!p) return;
    if (m.a && !p.in.a) p.act = true;
    p.in.u = m.u ? 1 : 0; p.in.d = m.d ? 1 : 0; p.in.l = m.l ? 1 : 0; p.in.r = m.r ? 1 : 0; p.in.a = m.a ? 1 : 0;
  }
  emote(id, i) {
    const p = this.players.find(q => q.id === id); if (!p) return;
    const E = ['📦 Need restock!', '👍 Nice one!', '🆘 Help!', '😅 Oops!'];
    if (E[i]) { p.say = E[i]; p.sayT = 1.8; this.sfx('pop'); }
  }
  remove(id) { this.players = this.players.filter(p => p.id !== id); }
  /* ---- spatial ---- */
  distToRect(p, s) {
    const cx = clamp(p.x, s.x, s.x + s.w), cy = clamp(p.y, s.y, s.y + s.h);
    return Math.hypot(p.x - cx, p.y - cy);
  }
  nearStation(p, range = 44) {
    let best = null, bd = 1e9;
    for (const s of this.st) { const d = this.distToRect(p, s); if (d < range && d < bd) { bd = d; best = s; } }
    return best;
  }
  nearestCustomer(p) {
    let best = null, bd = 1e9;
    for (const c of this.customers) {
      if (c.state !== 'waiting') continue;
      const d = Math.abs(c.x - p.x); if (d < 95 && d < bd) { bd = d; best = c; }
    }
    return best;
  }
  /* ---- actions ---- */
  act(p) {
    if (p.stun > 0) return;
    const s = this.nearStation(p);
    if (!s) {
      const i = this.puddles.findIndex(q => Math.hypot(q.x - p.x, q.y - p.y) < q.r + 10);
      if (i >= 0) { this.puddles.splice(i, 1); this.score += 2; this.fl(p.x, p.y - 30, '🧽 +2', '#9df'); this.sfx('pop'); }
      return;
    }
    if (s.kind === 'counter') return this.serve(p);
    if (s.broken) return this.deny(p, 'Broken! Hold action together!');
    if (s.kind === 'trash') { if (p.held) { p.held = null; this.sfx('trash'); } return; }
    if (s.kind === 'cups') { if (!p.held) { p.held = newCup(); this.sfx('pop'); } else this.deny(p, 'Hands full!'); return; }
    if (s.kind === 'pastry') { if (!p.held) { p.held = { type: 'pastry' }; this.sfx('pop'); } else this.deny(p, 'Hands full!'); return; }
    if (s.kind === 'shelf') { if (!p.held) { p.held = { type: 'crate', what: s.item }; this.sfx('pop'); } else this.deny(p, 'Hands full!'); return; }
    const h = p.held;
    if (h && h.type === 'crate') return this.restock(p, s, h);
    if (!h || h.type !== 'cup') return this.deny(p, 'Need a cup!');
    if (s.cd > 0) return;
    if (cupTotal(h) >= 4) return this.deny(p, 'Cup overflow!');
    if (s.kind === 'beans') {
      if (s.stock <= 0) return this.deny(p, 'Out of beans! Fetch a crate 📦');
      s.stock--; h.E++; if (h.t0 == null) h.t0 = this.time;
    } else if (s.kind === 'milk') {
      if (h.milk) return this.deny(p, 'Already has milk!');
      if (s.stock <= 0) return this.deny(p, `Out of ${s.label} milk! 📦`);
      s.stock--; h.milk = s.milk;
    } else { h[s.id]++; }
    s.cd = s.cdMax;
    this.sfx(s.kind === 'beans' ? 'grind' : 'pour');
  }
  restock(p, s, h) {
    const ok = (s.kind === 'beans' && h.what === 'beans') || (s.kind === 'milk' && h.what === s.milk);
    if (!ok) return this.deny(p, (s.kind === 'beans' || s.kind === 'milk') ? 'Wrong crate!' : "Can't restock that");
    if (s.stock >= s.cap) return this.deny(p, 'Already full!');
    s.stock = Math.min(s.cap, s.stock + (h.what === 'beans' ? BEAN_CRATE : MILK_CRATE));
    p.held = null; this.score += 3;
    this.fl(s.x + s.w / 2, s.y - 8, '📦 Restocked +$3', '#9df', 18);
    this.sfx('fix');
  }
  serve(p) {
    if (!p.held) return;
    if (p.held.type === 'crate') return this.deny(p, "Customers can't drink a crate!");
    const c = this.nearestCustomer(p);
    if (!c) return this.deny(p, 'Nobody there!');
    const h = p.held;
    let idx;
    if (h.type === 'pastry') idx = c.needs.findIndex(n => n.kind === 'pastry' && !n.done);
    else idx = c.needs.findIndex(n => n.kind === 'drink' && !n.done && matches(h, n));
    const coldFail = idx >= 0 && h.type === 'cup' && c.type.cold && h.t0 != null && this.time - h.t0 > COLD_T;
    if (idx < 0 || coldFail) {
      let line = c.type.wrong;
      if (coldFail) line = "It's LUKEWARM! Ugh!";
      else if (c.type.id === 'vince' && h.type === 'cup' && h.milk === 'whole') line = "DAIRY?! I SAID PLANT MILK!";
      else if (h.type === 'cup' && h.milk) {
        const mm = c.needs.find(n => n.kind === 'drink' && !n.done && n.milk && n.milk !== h.milk && matches(h, n, true));
        if (mm) line = `That's ${MILKS[h.milk].label} milk! I wanted ${MILKS[mm.milk].label}!`;
      }
      c.temp = line; c.tempT = 2.4;
      c.patience -= c.max * .2;
      p.held = null; this.combo = 0;
      this.sfx('bad'); this.ev.push({ e: 'shake', v: .25 });
      this.fl(c.x, 150, '😡', '#f55', 26);
      return;
    }
    const n = c.needs[idx]; n.done = true; p.held = null;
    const frac = clamp(c.patience / c.max, 0, 1);
    const tip = Math.round(frac * 10), mult = 1 + Math.min(this.combo, 5) * .2;
    const pay = Math.round(((n.kind === 'pastry' ? 6 : 10) + tip) * mult * this.diff.pay);
    this.score += pay; this.combo++; this.sfx('ok');
    this.fl(c.x, 150, `+$${pay}`, '#7dff8a', 24);
    if (c.needs.every(q => q.done)) {
      c.state = 'leaving'; c.lt = 0; c.happy = true; c.temp = c.type.thanks; c.tempT = 2;
      this.served++; this.happy++;
      if (this.happy % 8 === 0 && this.hearts < this.maxHearts) { this.hearts++; this.fl(W / 2, 60, '+❤️', '#f88', 30); }
    }
  }
  /* ---- customers ---- */
  spawnCustomer() {
    const free = [0, 1, 2, 3, 4].filter(i => !this.customers.some(c => c.slot === i));
    if (!free.length) return;
    const type = pick(TYPES.filter(t => this.time >= t.from));
    const max = 45 * type.pat * clamp(1 - this.time / 500, .6, 1) * this.diff.pat;
    const slot = pick(free);
    this.customers.push({
      id: this.cid++, slot, x: 100 + slot * 190, type, state: 'entering', enter: 0, needs: type.gen(),
      max, patience: max, stage: 0, say: type.lines[0], temp: null, tempT: 0, flash: 0, swapped: false, lt: 0, happy: false
    });
  }
  loseCustomer(c) {
    c.state = 'leaving'; c.lt = 0; c.happy = false; c.temp = pick(RAGE); c.tempT = 2;
    this.hearts--; this.combo = 0; this.sfx('bad'); this.ev.push({ e: 'shake', v: .5 });
    this.fl(c.x, 150, '-❤️', '#f55', 28);
    if (this.hearts <= 0) this.over = true;
  }
  /* ---- chaos ---- */
  chaos() {
    let e = pick(['break', 'break', 'spill', 'rush', 'dark', 'raccoon', 'spoil', 'spoil']);
    const broken = this.st.filter(s => s.broken).length;
    if (e === 'break' && broken >= 2) e = 'spill';
    if (e === 'dark' && this.dark > 0) e = 'spill';
    if (e === 'spoil' && !this.st.some(s => s.kind === 'milk' && s.stock > 0)) e = 'spill';
    if (e === 'break') {
      const s = pick(this.st.filter(q => q.canBreak && !q.broken));
      if (s) {
        s.broken = true; s.fix = 0;
        this.banner(`💥 The ${s.label} station broke!`, 'Stand near it & hold your action key (together is faster!)');
      }
    } else if (e === 'spoil') {
      const s = pick(this.st.filter(q => q.kind === 'milk' && q.stock > 0));
      if (s) {
        s.stock = 0;
        this.banner(`🤢 The ${s.label} milk went off!`, 'Grab a crate from the storeroom (left wall)');
      }
    } else if (e === 'spill') {
      for (let i = 0; i < 3; i++) this.puddles.push({ x: rand(110, W - 80), y: rand(250, 520), r: rand(32, 46), life: 25 });
      this.banner('🧃 SPILL!', 'Slippery floor. Press action on a puddle to mop');
    } else if (e === 'rush') {
      this.rushT = 14; this.spawnT = 0; this.banner('🚨 RUSH HOUR!', 'Customers incoming!');
    } else if (e === 'dark') {
      this.dark = 6; this.banner('💡 POWER OUTAGE!', 'Memorize those tickets...');
    } else {
      for (let i = 0; i < 2; i++) {
        const left = Math.random() < .5;
        this.raccoons.push({ id: this.rid++, x: left ? -40 : W + 40, y: rand(260, 520), vx: (left ? 1 : -1) * rand(230, 330) });
      }
      this.banner('🦝 RACCOON RAID!', 'Dodge them or lose what you carry');
    }
  }
  /* ---- tick ---- */
  tick() {
    const now = Date.now();
    const dt = Math.min(.1, (now - this.last) / 1000); this.last = now;
    if (!this.over) this.update(dt);
  }
  update(dt) {
    this.time += dt;
    for (const s of this.st) if (s.cd > 0) s.cd -= dt;
    for (const p of this.players) {
      if (p.stun > 0) p.stun -= dt;
      if (p.sayT > 0) p.sayT -= dt;
      let dx = p.in.r - p.in.l, dy = p.in.d - p.in.u;
      if (dx && dy) { dx *= .7071; dy *= .7071; }
      if (p.stun > 0) dx = dy = 0;
      const onP = this.puddles.some(q => Math.hypot(q.x - p.x, q.y - p.y) < q.r);
      const k = Math.min(1, (onP ? 1.4 : 14) * dt);
      p.vx += (dx * SPEED - p.vx) * k; p.vy += (dy * SPEED - p.vy) * k;
      p.x = clamp(p.x + p.vx * dt, 92, W - 18); p.y = clamp(p.y + p.vy * dt, 232, 544);
      if (dx) p.face = dx > 0 ? 1 : -1;
      if (p.act) { p.act = false; this.act(p); }
    }
    for (let i = 0; i < this.players.length; i++) for (let j = i + 1; j < this.players.length; j++) {
      const a = this.players[i], b = this.players[j];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d < 36 && d > 0) {
        const o = (36 - d) / 2, nx = (a.x - b.x) / d, ny = (a.y - b.y) / d;
        a.x += nx * o; a.y += ny * o; b.x -= nx * o; b.y -= ny * o;
      }
    }
    // repairs: 2+ people = full speed, solo = slow so nobody gets stuck
    for (const s of this.st) {
      if (!s.broken) continue;
      const n = this.players.filter(p => p.in.a && p.stun <= 0 && this.distToRect(p, s) < 60).length;
      const rate = n >= 2 ? 1 : n === 1 ? .3 : 0;
      s.fix = n > 0 ? s.fix + dt / 1.5 * rate : Math.max(0, s.fix - dt * .6);
      if (s.fix >= 1) {
        s.broken = false; s.fix = 0; this.score += 25; this.sfx('fix');
        this.fl(s.x + s.w / 2, s.y - 10, 'FIXED! +25', '#7dff8a', 22);
      }
    }
    for (const q of this.puddles) q.life -= dt;
    this.puddles = this.puddles.filter(q => q.life > 0);
    for (const r of this.raccoons) {
      r.x += r.vx * dt;
      for (const p of this.players) {
        if (p.stun <= 0 && Math.hypot(p.x - r.x, p.y - r.y) < 30) {
          p.stun = 1; p.vx = r.vx * .8;
          if (p.held) { p.held = null; p.say = 'MY STUFF!!'; } else p.say = 'Hey!';
          p.sayT = 1.3; this.sfx('bad');
        }
      }
    }
    this.raccoons = this.raccoons.filter(r => r.x > -80 && r.x < W + 80);
    // spawning scales with party size and difficulty
    if (this.rushT > 0) this.rushT -= dt;
    this.spawnT -= dt;
    if (this.spawnT <= 0) {
      this.spawnCustomer();
      const n = Math.max(1, this.players.length);
      const partyMult = [1.4, 1, .8, .7][Math.min(n, 4) - 1];
      this.spawnT = clamp(8 - this.time / 40, 3.2, 8) * partyMult * this.diff.spawn * (this.rushT > 0 ? .4 : 1) * rand(.8, 1.2);
    }
    this.eventT -= dt;
    if (this.eventT <= 0) {
      this.chaos();
      this.eventT = Math.max(9 * this.diff.event, rand(15, 25) * this.diff.event - this.time / 30);
    }
    if (this.dark > 0) this.dark -= dt;
    for (const c of this.customers) {
      if (c.tempT > 0) c.tempT -= dt;
      if (c.flash > 0) c.flash -= dt;
      if (c.state === 'entering') { c.enter += dt / .7; if (c.enter >= 1) { c.enter = 1; c.state = 'waiting'; } }
      else if (c.state === 'waiting') {
        c.patience -= dt * c.type.drain;
        const f = c.patience / c.max;
        const st = f < .4 ? 2 : f < .7 ? 1 : 0;
        if (st > c.stage) { c.stage = st; c.say = c.type.lines[st]; }
        if (c.type.swap && !c.swapped && f < .55) {
          c.swapped = true;
          const old = c.needs[0].r; let nr; do { nr = pick(ANY); } while (nr === old);
          c.needs = [mkDrink(nr)]; c.flash = 2; c.temp = "Actually... I changed my mind!"; c.tempT = 2.2; this.sfx('alarm');
        }
        if (c.patience <= 0 && !this.over) this.loseCustomer(c);
      } else if (c.state === 'leaving') c.lt += dt;
    }
    this.customers = this.customers.filter(c => !(c.state === 'leaving' && c.lt > 1.2));
  }
  /* ---- snapshot ---- */
  heldLabel(h) {
    if (!h) return null;
    if (h.type === 'pastry') return '🥐';
    if (h.type === 'crate') return (h.what === 'beans' ? BEANS_ICON : MILKS[h.what].icon) + '📦';
    let t = iconsFromParts(h.E, h.milk, h.S, h.I) || '🥤';
    if (h.t0 != null && h.I === 0) {
      const age = this.time - h.t0;
      t += age < COLD_T * .6 ? '♨️' : age < COLD_T ? '🌡️' : '🥶';
    }
    return t;
  }
  snap() {
    const r1 = v => Math.round(v * 10) / 10, r2 = v => Math.round(v * 100) / 100;
    const s = {
      t: 'snap', time: r1(this.time), score: this.score, hearts: this.hearts, combo: this.combo,
      maxHearts: this.maxHearts, diff: this.diffId,
      rush: this.rushT > 0, dark: r1(Math.max(0, this.dark)),
      players: this.players.map(p => ({
        id: p.id, name: p.name, color: p.color, x: r1(p.x), y: r1(p.y), face: p.face,
        held: this.heldLabel(p.held), stun: p.stun > 0, say: p.sayT > 0 ? p.say : ''
      })),
      customers: this.customers.map(c => ({
        id: c.id, slot: c.slot, x: c.x, name: c.type.name, emoji: c.type.emoji, ghost: !!c.type.ghost,
        state: c.state, enter: r2(c.enter), lt: r2(c.lt), happy: c.happy, f: r2(c.patience / c.max),
        bubble: c.tempT > 0 ? c.temp : c.say, hot: c.tempT > 0, flash: c.flash > 0,
        needs: c.needs.map(n => ({ d: n.done, ic: needIcons(n) }))
      })),
      puddles: this.puddles.map(q => ({ x: r1(q.x), y: r1(q.y), r: r1(q.r), life: r1(q.life) })),
      raccoons: this.raccoons.map(r => ({ id: r.id, x: r1(r.x), y: r1(r.y), vx: r1(r.vx) })),
      st: this.st.filter(q => q.kind !== 'counter').map(q => ({
        id: q.id, cd: q.cdMax ? r2(Math.max(0, q.cd) / q.cdMax) : 0, broken: q.broken, fix: r2(q.fix), stock: q.stock
      })),
      ev: this.ev
    };
    this.ev = [];
    return s;
  }
  stats() { return { score: this.score, served: this.served, time: Math.floor(this.time), diff: this.diffId }; }
}
/* ============================ parties & networking ============================ */
const parties = new Map();
let nextId = 1;
const send = (ws, o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
const broadcast = (party, o) => { const m = JSON.stringify(o); party.members.forEach(c => c.ws.readyState === 1 && c.ws.send(m)); };
const cleanName = n => String(n || '').replace(/[<>]/g, '').trim().slice(0, 14) || 'Barista';
function makeCode() {
  let c;
  do { c = Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.random() * 24 | 0]).join(''); } while (parties.has(c));
  return c;
}
function partyInfo(p) {
  return {
    t: 'party', code: p.code, leader: p.leader, public: p.public, state: p.state, max: MAX_PLAYERS, diff: p.diff,
    members: p.members.map(m => ({ id: m.id, name: m.name, color: m.color, ready: m.ready }))
  };
}
const broadcastParty = p => broadcast(p, partyInfo(p));
function addToParty(c, p) {
  c.party = p; c.ready = false;
  c.color = COLORS.find(col => !p.members.some(m => m.color === col)) || COLORS[0];
  p.members.push(c);
  broadcast(p, { t: 'chat', sys: true, msg: `${c.name} joined the party` });
  broadcastParty(p);
}
function leaveParty(c, closing) {
  const p = c.party; if (!p) return;
  c.party = null; c.ready = false;
  p.members = p.members.filter(m => m !== c);
  if (p.game) p.game.remove(c.id);
  if (!p.members.length) { clearInterval(p.timer); parties.delete(p.code); }
  else {
    if (p.leader === c.id) p.leader = p.members[0].id;
    broadcast(p, { t: 'chat', sys: true, msg: `${c.name} left the party` });
    broadcastParty(p);
  }
  if (!closing) send(c.ws, { t: 'left' });
}
function startGame(p) {
  p.state = 'play';
  const game = new Game(p.members, p.diff);
  p.game = game;
  broadcast(p, { t: 'start', layout: LAYOUT, diff: p.diff });
  p.timer = setInterval(() => {
    game.tick();
    broadcast(p, game.snap());
    if (game.over) endGame(p);
  }, TICK_MS);
  broadcastParty(p);
}
function endGame(p) {
  clearInterval(p.timer);
  const stats = p.game ? p.game.stats() : { score: 0, served: 0, time: 0 };
  p.game = null; p.state = 'lobby';
  p.members.forEach(m => { m.ready = false; });
  broadcast(p, { t: 'over', stats });
  broadcastParty(p);
}
function handle(c, m) {
  if (!m || typeof m.t !== 'string') return;
  switch (m.t) {
    case 'hello': c.name = cleanName(m.name); break;
    case 'list':
      send(c.ws, {
        t: 'list',
        parties: [...parties.values()]
          .filter(p => p.public && p.state === 'lobby' && p.members.length < MAX_PLAYERS)
          .map(p => ({ code: p.code, leader: (p.members.find(x => x.id === p.leader) || {}).name, count: p.members.length, max: MAX_PLAYERS, diff: p.diff }))
      });
      break;
    case 'create': {
      leaveParty(c, true);
      if (m.name) c.name = cleanName(m.name);
      const p = { code: makeCode(), leader: c.id, public: !!m.public, diff: DIFFS[m.diff] ? m.diff : 'normal', members: [], state: 'lobby', game: null, timer: null };
      parties.set(p.code, p);
      addToParty(c, p);
      break;
    }
    case 'join': {
      if (m.name) c.name = cleanName(m.name);
      const p = parties.get(String(m.code || '').toUpperCase().trim());
      if (!p) return send(c.ws, { t: 'error', msg: 'No party with that code.' });
      if (p.state !== 'lobby') return send(c.ws, { t: 'error', msg: 'That shift already started!' });
      if (p.members.length >= MAX_PLAYERS) return send(c.ws, { t: 'error', msg: 'Party is full.' });
      if (c.party === p) return;
      leaveParty(c, true);
      addToParty(c, p);
      break;
    }
    case 'public': if (c.party && c.party.leader === c.id) { c.party.public = !!m.v; broadcastParty(c.party); } break;
    case 'diff':
      if (c.party && c.party.leader === c.id && c.party.state === 'lobby' && DIFFS[m.v]) {
        c.party.diff = m.v;
        broadcast(c.party, { t: 'chat', sys: true, msg: `Difficulty set to ${m.v.toUpperCase()}` });
        broadcastParty(c.party);
      }
      break;
    case 'ready': if (c.party && c.party.state === 'lobby') { c.ready = !!m.v; broadcastParty(c.party); } break;
    case 'start': {
      const p = c.party;
      if (!p || p.leader !== c.id || p.state !== 'lobby') return;
      if (p.members.some(x => x.id !== p.leader && !x.ready)) return send(c.ws, { t: 'error', msg: 'Waiting for everyone to ready up.' });
      startGame(p);
      break;
    }
    case 'chat':
      if (c.party) broadcast(c.party, { t: 'chat', from: c.name, color: c.color, msg: String(m.msg || '').slice(0, 120) });
      break;
    case 'in': if (c.party && c.party.game) c.party.game.input(c.id, m); break;
    case 'emote': if (c.party && c.party.game) c.party.game.emote(c.id, m.i | 0); break;
    case 'leave': leaveParty(c); break;
  }
}
function onConnection(ws) {
  const c = { id: nextId++, ws, name: 'Barista', color: COLORS[0], ready: false, party: null, alive: true };
  ws._c = c;
  ws.on('pong', () => { c.alive = true; });
  ws.on('message', raw => {
    if (raw.length > 2000) return;
    let m; try { m = JSON.parse(raw); } catch { return; }
    try { handle(c, m); } catch (err) { console.error('handler error:', err); }
  });
  ws.on('close', () => leaveParty(c, true));
  ws.on('error', () => {});
  send(ws, { t: 'welcome', id: c.id });
}
function lanIPs() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces()))
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) out.push(i.address);
  return out;
}
function start(port = 3000) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (req.url === '/' || req.url.startsWith('/?')) {
        try {
          const html = fs.readFileSync(path.join(__dirname, '..', 'client', 'index.html'));
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html);
        } catch { res.writeHead(500); res.end('client missing'); }
      } else if (req.url === '/health') { res.writeHead(200); res.end('ok'); }
      else { res.writeHead(404); res.end('not found'); }
    });
    const wss = new WebSocketServer({ server });
    wss.on('connection', onConnection);
    setInterval(() => {
      wss.clients.forEach(ws => {
        if (ws._c && !ws._c.alive) return ws.terminate();
        if (ws._c) ws._c.alive = false;
        try { ws.ping(); } catch {}
      });
    }, 25000).unref();
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => {
      console.log(`☕ Brew-Haha server listening on :${server.address().port}`);
      resolve({ port: server.address().port, server });
    });
  });
}
module.exports = { start, lanIPs };
if (require.main === module) start(process.env.PORT || 3000);
process.on('uncaughtException', e => console.error('Server error:', e));
