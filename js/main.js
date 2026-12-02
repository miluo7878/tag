// 客户端主逻辑：菜单 / 联机 / 移动 / 技能 / 道具 / HUD
import { Net } from './net.js';
import { P2PNet } from './p2p.js';
import { drawGame, drawMinimap, drawSkinPreview } from './render.js';
import {
  makeMap, isFree, speedMulAt, forceAt, portalAt, ITEM_INFO,
  PLAYER_HALF, RUNNER_SPEED, HUNTER_SPEED, DODGE_CD, DODGE_MS, DODGE_SPEED, SKILL_CD,
  RUNNER_SKILL_MS, HUNTER_DASH_MS, HUNTER_DASH_SPEED,
  ATTACK_CD, ATTACK_LOCK, ATTACK_RANGE,
  WORLD_W, WORLD_H, PICK_RADIUS,
} from './mapgen.js';
import { SKIN_COLORS, SKIN_ICONS, SKIN_PATTERNS, sanitizeSkin } from './skin.js';

const $ = (id) => document.getElementById(id);

const canvas = $('game');
const ctx = canvas.getContext('2d');
const minimap = $('minimap');
const mmCtx = minimap.getContext('2d');
const flashEl = $('flash');
const toastEl = $('toast');

const view = { w: window.innerWidth, h: window.innerHeight, dpr: Math.min(2, window.devicePixelRatio || 1) };

const storedSkin = (() => {
  try { return JSON.parse(localStorage.getItem('duochase.skin') || 'null'); } catch { return null; }
})();

const S = {
  name: localStorage.getItem('duochase.name') || '',
  skin: sanitizeSkin(storedSkin),
  connected: false,
  you: null,
  code: '',
  role: null,
  seed: 0,
  map: null,
  started: false,
  over: false,
  players: [],
  score: { runner: 0, hunter: 0 },
  remaining: 0,
  items: new Map(),
  effects: [],
  held: null,
  keys: new Set(),
  facing: { x: 0, y: 1 },
  zoomKick: 1,
  hitFlashUntil: 0,
  lastSendAt: 0,
  dodgeCd: 0,
  skillCd: 0,
  speedUntil: 0,
  dashUntil: 0,
  dashSpeed: 0,
  invUntil: 0,
  revealUntil: 0,
  portalCd: 0,
  attackReadyAt: 0,
  attackLockUntil: 0,
  attackDir: { x: 0, y: 1 },
  hitstopUntil: 0,
  aim: { active: false, x: 0, y: 0 },
  shake: 0,
  flashUntil: 0,
  pickPending: new Set(),
  ping: 0,
  lastPingAt: 0,
  camera: { x: 0, y: 0, zoom: 1.2 },
  me: {
    x: 0, y: 0, dir: Math.PI / 2, half: PLAYER_HALF, name: '',
    role: null, invuln: false, shield: false, hiddenUntil: 0,
    stunUntil: 0, moving: false,
  },
  rival: {
    x: 0, y: 0, tx: 0, ty: 0, dir: Math.PI / 2, half: PLAYER_HALF,
    name: '对手', role: null, skin: sanitizeSkin(null), invuln: false, shield: false,
    hiddenUntil: 0, visible: false, attackUntil: 0,
  },
};

let net = null;

// ------------------------------------------------------------------ 工具
function resize() {
  view.w = window.innerWidth;
  view.h = window.innerHeight;
  view.dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.floor(view.w * view.dpr);
  canvas.height = Math.floor(view.h * view.dpr);
  canvas.style.width = view.w + 'px';
  canvas.style.height = view.h + 'px';
}
window.addEventListener('resize', resize);
resize();

let toastTimer = 0;
function toast(msg, ms = 2000) {
  toastEl.textContent = msg;
  toastEl.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), ms);
}

function addEffect(kind, x, y, color, dur = 520, extra = {}) {
  S.effects.push({ kind, x, y, color, t0: performance.now(), dur, size: 46, ...extra });
  if (S.effects.length > 80) S.effects.shift();
}

function fmtTime(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// ------------------------------------------------------------------ 音效（WebAudio 合成，无外部资源）
let audioCtx = null;
let muted = localStorage.getItem('duochase.mute') === '1';

function initAudio() {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch { /* 忽略 */ }
}

function noiseBurst(dur, freq, gain) {
  const len = Math.floor(audioCtx.sampleRate * dur);
  const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = audioCtx.createBufferSource();
  src.buffer = buf;
  const filter = audioCtx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = freq;
  filter.Q.value = 0.9;
  const g = audioCtx.createGain();
  g.gain.value = gain;
  src.connect(filter);
  filter.connect(g);
  g.connect(audioCtx.destination);
  src.start();
}

function sfx(kind) {
  if (muted || !audioCtx) return;
  try {
    const t = audioCtx.currentTime;
    if (kind === 'hit') {
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(170, t);
      o.frequency.exponentialRampToValueAtTime(42, t + 0.22);
      g.gain.setValueAtTime(0.30, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.32);
      o.connect(g);
      g.connect(audioCtx.destination);
      o.start(t);
      o.stop(t + 0.33);
      noiseBurst(0.2, 1500, 0.26);
    } else if (kind === 'slash') {
      noiseBurst(0.16, 2500, 0.14);
    } else if (kind === 'dodge') {
      noiseBurst(0.12, 1800, 0.09);
    } else if (kind === 'pick') {
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.type = 'triangle';
      o.frequency.setValueAtTime(660, t);
      o.frequency.linearRampToValueAtTime(990, t + 0.08);
      g.gain.setValueAtTime(0.12, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
      o.connect(g);
      g.connect(audioCtx.destination);
      o.start(t);
      o.stop(t + 0.15);
    }
  } catch { /* 忽略 */ }
}

function syncSoundButton() {
  const btn = $('sound-btn');
  if (btn) btn.textContent = muted ? '声音：关' : '声音：开';
}

function toggleMute() {
  muted = !muted;
  localStorage.setItem('duochase.mute', muted ? '1' : '0');
  syncSoundButton();
  toast(muted ? '已静音' : '声音已开启', 1200);
  if (!muted) {
    initAudio();
    sfx('pick');
  }
}

// ------------------------------------------------------------------ 外观编辑器
const previewCanvas = $('skin-preview');

function renderSkinUI() {
  const colorRow = $('color-row');
  colorRow.innerHTML = '';
  for (const c of SKIN_COLORS) {
    const b = document.createElement('button');
    b.className = 'swatch' + (S.skin.color === c ? ' active' : '');
    b.style.background = c;
    b.setAttribute('aria-label', c);
    b.onclick = () => { S.skin.color = c; saveSkin(); renderSkinUI(); };
    colorRow.appendChild(b);
  }

  const iconRow = $('icon-row');
  iconRow.innerHTML = '';
  for (const g of SKIN_ICONS) {
    const b = document.createElement('button');
    b.className = 'icon-btn' + (S.skin.icon === g ? ' active' : '');
    b.textContent = g;
    b.onclick = () => { S.skin.icon = g; saveSkin(); renderSkinUI(); };
    iconRow.appendChild(b);
  }

  const patternRow = $('pattern-row');
  patternRow.innerHTML = '';
  for (const [p, label] of SKIN_PATTERNS) {
    const b = document.createElement('button');
    b.className = 'pattern-btn' + (S.skin.pattern === p ? ' active' : '');
    b.textContent = label;
    b.onclick = () => { S.skin.pattern = p; saveSkin(); renderSkinUI(); };
    patternRow.appendChild(b);
  }

  drawSkinPreview(previewCanvas, S.skin);
}

function saveSkin() {
  localStorage.setItem('duochase.skin', JSON.stringify(S.skin));
  if (net && S.connected && !S.started) net.send({ t: 'skin', skin: S.skin });
}

// ------------------------------------------------------------------ 联机
function wireHandlers(conn) {
  conn.on('welcome', (msg) => {
    S.you = msg.you;
    S.code = msg.code;
    S.players = msg.players;
    S.role = msg.role;
    S.connected = true;
    $('menu').classList.add('hidden');
    $('waiting').classList.remove('hidden');
    $('wait-code').textContent = msg.code;
    $('room-code-mini').textContent = msg.code;
    $('wait-hint').textContent = '对手进入后自动开始。';
    try {
      const u = new URL(location.href);
      u.searchParams.set('room', msg.code);
      history.replaceState(null, '', u);
    } catch { /* 忽略 */ }
  });

  conn.on('wait', (msg) => {
    S.started = false;
    S.over = false;
    if (msg.code) S.code = msg.code;
    $('wait-code').textContent = S.code;
    $('waiting').classList.remove('hidden');
    $('hud').classList.add('hidden');
    $('result').classList.add('hidden');
  });

  conn.on('peer', (msg) => {
    const p = msg.player;
    if (!p || p.id === S.you) return;
    S.rival.name = p.name;
    S.rival.role = p.role;
    S.rival.skin = sanitizeSkin(p.skin);
    const known = S.players.find((x) => x.id === p.id);
    if (known) Object.assign(known, p);
    else S.players.push(p);
  });

  conn.on('skin', (msg) => {
    const p = msg.player;
    if (p && p.id !== S.you) {
      S.rival.skin = sanitizeSkin(p.skin);
      S.rival.name = p.name;
      S.rival.role = p.role;
    }
  });

  conn.on('round', (msg) => setupRound(msg));
  conn.on('s', (msg) => applySnapshot(msg));

  conn.on('held', (msg) => {
    const hadHeld = !!S.held;
    S.held = msg.item;
    S.pickPending.clear();
    if (msg.item && !hadHeld) sfx('pick');
  });

  conn.on('itemGone', (msg) => {
    const it = S.items.get(msg.id);
    if (it) it.gone = true;
    S.pickPending.delete(msg.id);
  });

  conn.on('itemOn', (msg) => {
    const it = S.items.get(msg.id);
    if (it) it.gone = false;
  });

  conn.on('fx', (msg) => handleFx(msg));

  conn.on('attack', (msg) => {
    if (msg.id === S.you) return;
    S.rival.attackUntil = performance.now() + 340;
    S.rival.attackDir = msg.d;
    addEffect('claw', msg.x, msg.y, '255,70,55', 520, { dir: msg.d, range: ATTACK_RANGE });
    addEffect('crack', msg.x, msg.y, '120,20,12', 820, { dir: msg.d, range: ATTACK_RANGE });
    sfx('slash');
  });

  conn.on('hit', (msg) => {
    const now = performance.now();
    S.shake = 3.6;
    S.hitstopUntil = now + 110;
    S.hitFlashUntil = now + 240;
    S.zoomKick = 1.07;
    addEffect('claw', msg.x, msg.y, '255,70,55', 520, { dir: msg.dir || 0, range: ATTACK_RANGE });
    addEffect('crack', msg.x, msg.y, '120,20,12', 880, { dir: msg.dir || 0, range: ATTACK_RANGE });
    addEffect('impact', msg.x, msg.y, '255,240,225', 480, { size: 96 });
    addEffect('text', msg.x, msg.y - 18, '255,74,59', 950, { text: `${msg.count} 打!`, size: 42 });
    S.flashUntil = Math.max(S.flashUntil, now + 90);
    sfx('hit');
    if (msg.victim === S.you) {
      S.me.x = msg.respawn[0];
      S.me.y = msg.respawn[1];
      S.invUntil = now + 1400;
      S.me.invuln = true;
      S.attackLockUntil = 0;
      snapCamera();
      toast('被抓住了！快跑');
    } else {
      toast(`抓到了 ${msg.count} / 3`, 1400);
    }
  });

  conn.on('attackEnd', (msg) => {
    if (msg.id === S.you) return;
    addEffect('whiff', msg.x, msg.y, '255,255,255', 340, { size: 36, dir: msg.d });
  });

  conn.on('over', (msg) => {
    S.over = true;
    S.started = false;
    const hunterWin = msg.winner === 'hunter';
    $('result-title').textContent = hunterWin ? '抓捕方胜利' : '逃跑方胜利';
    $('result-sub').textContent = `抓捕 ${msg.score.hunter} / 3 · ${hunterWin ? '三抓达成' : '成功生存到时间结束'}`;
    $('result').classList.remove('hidden');
    $('hud').classList.add('hidden');
  });

  conn.on('correct', (msg) => {
    if (Math.hypot(msg.x - S.me.x, msg.y - S.me.y) > 90) {
      S.me.x = msg.x;
      S.me.y = msg.y;
    }
  });

  conn.on('tp', (msg) => {
    S.me.x = msg.x;
    S.me.y = msg.y;
    snapCamera();
  });

  conn.on('error', (msg) => {
    toast(msg.msg || '出错了', 2600);
    $('join-btn').disabled = false;
    $('menu-hint').textContent = msg.msg || '';
    if (!S.started) {
      $('waiting').classList.add('hidden');
      $('menu').classList.remove('hidden');
    }
  });

  conn.on('pong', (msg) => {
    S.ping = Math.round(performance.now() - msg.ts);
  });

  conn.on('peerLeft', (msg) => {
    toast(`${msg.name || '对手'} 离开了房间`, 2400);
    S.rival.visible = false;
  });

  conn.on('disconnect', () => {
    S.connected = false;
    $('join-btn').disabled = false;
    if (S.started || !$('hud').classList.contains('hidden')) toast('与服务器断开连接', 3000);
    S.started = false;
    S.over = false;
    $('hud').classList.add('hidden');
    $('waiting').classList.add('hidden');
    $('result').classList.add('hidden');
    $('menu').classList.remove('hidden');
  });
}

function setupRound(msg) {
  S.seed = msg.seed;
  S.map = makeMap(msg.seed);
  S.role = msg.role;
  S.me.role = msg.role;
  S.me.name = S.name;
  S.score = msg.score;
  S.remaining = Math.max(0, msg.endsAt - Date.now());
  S.started = true;
  S.over = false;
  S.items = new Map(msg.items.map((i) => [i.id, { ...i, gone: false }]));
  S.held = null;
  S.effects = [];
  S.pickPending.clear();
  S.dodgeCd = 0;
  S.skillCd = 0;
  S.speedUntil = 0;
  S.dashUntil = 0;
  S.revealUntil = 0;
  S.invUntil = 0;
  S.portalCd = 0;
  S.attackReadyAt = 0;
  S.attackLockUntil = 0;
  S.attackDir = { x: 0, y: 1 };
  S.hitstopUntil = 0;
  S.me.stunUntil = 0;
  S.me.invuln = false;
  S.me.shield = false;
  S.me.hiddenUntil = 0;
  S.me.x = msg.spawn[0];
  S.me.y = msg.spawn[1];
  S.me.dir = Math.PI / 2;

  const opp = msg.opponent;
  S.rival.name = opp?.name || '对手';
  S.rival.role = opp?.role || (msg.role === 'runner' ? 'hunter' : 'runner');
  S.rival.skin = sanitizeSkin(opp?.skin);
  const otherSpawn = S.map.spawns[S.role === 'runner' ? 1 : 0];
  S.rival.x = otherSpawn.x;
  S.rival.y = otherSpawn.y;
  S.rival.tx = otherSpawn.x;
  S.rival.ty = otherSpawn.y;
  S.rival.visible = true;
  S.rival.invuln = false;
  S.rival.shield = false;
  S.rival.hiddenUntil = 0;
  S.rival.attackUntil = 0;

  $('menu').classList.add('hidden');
  $('waiting').classList.add('hidden');
  $('result').classList.add('hidden');
  $('hud').classList.remove('hidden');
  $('room-code-mini').textContent = S.code;

  const badge = $('role-badge');
  badge.textContent = S.role === 'hunter' ? '抓捕方 · 猎人' : '逃跑方 · 跑者';
  badge.className = 'badge ' + S.role;
  $('skill-q-label').textContent = S.role === 'hunter' ? '突进感知' : '疾风加速';
  $('skill-j').style.display = S.role === 'hunter' ? '' : 'none';
  $('hint-bar').textContent = S.role === 'hunter'
    ? 'WASD 移动 · J/左键 爪击（鼠标瞄准）· Q 突进 · Space 闪避 · E 道具'
    : 'WASD 移动 · 坚持 75 秒 · Space 闪避 · Q 加速 · E 道具';

  snapCamera();
  toast(S.role === 'hunter' ? '你是抓捕方：贴近后原地爪击，鼠标决定出爪方向！' : '你是逃跑方：撑住 75 秒，别被抓住！', 2800);
}

function applySnapshot(msg) {
  S.remaining = msg.timer;
  S.score = msg.score;
  S.over = msg.over;
  const now = performance.now();

  for (const [id, x, y, dir, flags] of msg.p) {
    if (id === S.you) {
      if (Math.hypot(x - S.me.x, y - S.me.y) > 90) {
        S.me.x = x;
        S.me.y = y;
      }
      S.me.invuln = (flags & 2) !== 0 || now < S.invUntil;
      S.me.shield = (flags & 8) !== 0;
      if (flags & 4) S.me.hiddenUntil = now + 200;
      if (flags & 16) S.me.stunUntil = now + 140;
    } else {
      const d = Math.hypot(x - S.rival.x, y - S.rival.y);
      S.rival.tx = x;
      S.rival.ty = y;
      if (d > 240) {
        S.rival.x = x;
        S.rival.y = y;
      }
      S.rival.dir = dir;
      S.rival.invuln = (flags & 2) !== 0;
      S.rival.shield = (flags & 8) !== 0;
      S.rival.hiddenUntil = (flags & 4) ? now + 200 : 0;
      S.rival.attackUntil = (flags & 64) ? now + 160 : 0;
      S.rival.visible = true;
    }
  }
}

function handleFx(msg) {
  const now = performance.now();
  switch (msg.kind) {
    case 'dodge':
      addEffect('dodge', msg.x, msg.y, '255,255,255', 380, { size: 30 });
      break;
    case 'skill':
      addEffect('skill', msg.x, msg.y, msg.role === 'hunter' ? '230,80,66' : '70,200,140', 620, { size: 64 });
      break;
    case 'shieldBreak':
      addEffect('shieldBreak', msg.x, msg.y, '80,220,190', 620, { size: 58, glyph: '◇' });
      S.me.shield = false;
      break;
    case 'dodgeBlock':
      addEffect('dodgeBlock', msg.x, msg.y, '255,238,170', 520, { size: 50, glyph: '✕' });
      break;
    case 'blink':
      addEffect('blink', msg.to[0], msg.to[1], '172,124,255', 460, { from: msg.from, to: msg.to });
      if (msg.id === S.you) {
        S.me.x = msg.to[0];
        S.me.y = msg.to[1];
        snapCamera();
      }
      break;
    case 'flash':
      if (msg.id !== S.you) S.flashUntil = now + 620;
      break;
    case 'item': {
      const info = ITEM_INFO[msg.item];
      if (info) {
        const hex = info.color.replace('#', '');
        const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(',');
        addEffect('item', msg.x, msg.y, rgb, 520, { glyph: info.glyph, size: 34 });
      }
      if (msg.id === S.you) {
        if (msg.item === 'speed') S.speedUntil = now + 7000;
        if (msg.item === 'smoke') S.me.hiddenUntil = now + 3000;
        if (msg.item === 'shield') S.me.shield = true;
      }
      break;
    }
    default:
      break;
  }
}

// ------------------------------------------------------------------ 操作
function meSpeed(now) {
  let speed = S.role === 'hunter' ? HUNTER_SPEED : RUNNER_SPEED;
  if (now < S.speedUntil) speed *= 1.5;
  speed *= speedMulAt(S.map, S.me.x, S.me.y);
  return speed;
}

function doDodge() {
  const now = performance.now();
  if (!S.started || S.over || now < S.dodgeCd) return;
  S.dodgeCd = now + DODGE_CD;
  S.dashUntil = now + 240;
  S.dashSpeed = DODGE_SPEED;
  S.invUntil = now + DODGE_MS;
  S.me.invuln = true;
  net.send({ t: 'dodge' });
  addEffect('dodge', S.me.x, S.me.y, '255,255,255', 380, { size: 30 });
  sfx('dodge');
}

function doSkill() {
  const now = performance.now();
  if (!S.started || S.over || now < S.skillCd) return;
  if (S.role === 'hunter') {
    S.skillCd = now + SKILL_CD.hunter;
    S.dashUntil = now + HUNTER_DASH_MS;
    S.dashSpeed = HUNTER_DASH_SPEED;
    S.revealUntil = now + 3200;
    addEffect('skill', S.me.x, S.me.y, '230,80,66', 620, { size: 64 });
  } else {
    S.skillCd = now + SKILL_CD.runner;
    S.speedUntil = now + RUNNER_SKILL_MS;
    addEffect('skill', S.me.x, S.me.y, '70,200,140', 620, { size: 64 });
  }
  net.send({ t: 'skill' });
  sfx('slash');
}

const mouse = { x: window.innerWidth / 2 + 160, y: window.innerHeight / 2, active: true };
canvas.addEventListener('mousemove', (e) => {
  mouse.x = e.clientX;
  mouse.y = e.clientY;
  mouse.active = true;
});
canvas.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  mouse.x = e.clientX;
  mouse.y = e.clientY;
  mouse.active = true;
  doAttack();
});

function attackAim() {
  if (!mouse.active) return { x: S.facing.x, y: S.facing.y };
  const wx = S.camera.x + (mouse.x - view.w / 2) / S.camera.zoom;
  const wy = S.camera.y + (mouse.y - view.h / 2) / S.camera.zoom;
  let dx = wx - S.me.x;
  let dy = wy - S.me.y;
  const len = Math.hypot(dx, dy);
  if (len < 12) return { x: S.facing.x, y: S.facing.y };
  dx /= len;
  dy /= len;
  return { x: dx, y: dy };
}

// 原地爪击：锁步，朝准星方向划出三道爪痕
function doAttack() {
  const now = performance.now();
  if (!S.started || S.over || S.role !== 'hunter') return;
  if (now < S.attackReadyAt || now < S.me.stunUntil) return;
  const aim = attackAim();
  S.attackDir = aim;
  S.me.dir = Math.atan2(aim.y, aim.x);
  S.attackLockUntil = now + ATTACK_LOCK;
  S.attackReadyAt = now + ATTACK_CD;
  S.shake = Math.max(S.shake, 2.2);
  S.zoomKick = 1.025;
  S.hitFlashUntil = Math.max(S.hitFlashUntil, now + 120);
  net.send({ t: 'attack', d: S.me.dir });
  addEffect('claw', S.me.x, S.me.y, '255,70,55', 520, { dir: S.me.dir, range: ATTACK_RANGE });
  addEffect('crack', S.me.x, S.me.y, '120,20,12', 820, { dir: S.me.dir, range: ATTACK_RANGE });
  sfx('slash');
}

function findBlinkTarget() {
  const me = S.me;
  let last = null;
  for (let d = 20; d <= 300; d += 10) {
    const x = me.x + S.facing.x * d;
    const y = me.y + S.facing.y * d;
    if (!isFree(S.map, x, y, PLAYER_HALF)) break;
    last = { x, y };
  }
  return last;
}

function useItem() {
  if (!S.started || S.over || !S.held) return;
  const item = S.held;
  const now = performance.now();
  if (item.type === 'blink') {
    const target = findBlinkTarget();
    if (!target) { toast('前方空间不足，无法跳跃'); return; }
    net.send({ t: 'use', x: target.x, y: target.y });
    addEffect('blink', target.x, target.y, '172,124,255', 460, {
      from: [S.me.x, S.me.y], to: [target.x, target.y],
    });
    S.me.x = target.x;
    S.me.y = target.y;
    snapCamera();
  } else {
    net.send({ t: 'use', x: S.me.x, y: S.me.y });
    if (item.type === 'speed') S.speedUntil = now + 7000;
    if (item.type === 'smoke') S.me.hiddenUntil = now + 3000;
    if (item.type === 'shield') S.me.shield = true;
  }
  S.held = null;
}

const CODE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'KeyQ', 'KeyE', 'KeyJ']);

window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement) {
    if (e.key === 'Enter') join();
    return;
  }
  if (CODE_KEYS.has(e.code)) {
    if (S.started) e.preventDefault();
  }
  if (e.repeat) return;
  if (e.code === 'Space') doDodge();
  else if (e.code === 'KeyQ') doSkill();
  else if (e.code === 'KeyJ') doAttack();
  else if (e.code === 'KeyE') useItem();
  else if (e.code === 'KeyM') toggleMute();
  S.keys.add(e.code);
});

window.addEventListener('keyup', (e) => {
  S.keys.delete(e.code);
});

window.addEventListener('blur', () => S.keys.clear());

function readMoveInput() {
  let x = 0;
  let y = 0;
  if (S.keys.has('KeyW') || S.keys.has('ArrowUp')) y -= 1;
  if (S.keys.has('KeyS') || S.keys.has('ArrowDown')) y += 1;
  if (S.keys.has('KeyA') || S.keys.has('ArrowLeft')) x -= 1;
  if (S.keys.has('KeyD') || S.keys.has('ArrowRight')) x += 1;
  if (x || y) {
    const len = Math.hypot(x, y);
    x /= len;
    y /= len;
    S.facing.x = x;
    S.facing.y = y;
    S.me.dir = Math.atan2(y, x);
  }
  return { x, y };
}

// ------------------------------------------------------------------ 帧循环
function snapCamera() {
  S.camera.x = S.me.x;
  S.camera.y = S.me.y;
}

function clampCamera() {
  const halfW = view.w / S.camera.zoom / 2;
  const halfH = view.h / S.camera.zoom / 2;
  const cx = WORLD_W > halfW * 2 ? Math.min(Math.max(S.camera.x, halfW), WORLD_W - halfW) : WORLD_W / 2;
  const cy = WORLD_H > halfH * 2 ? Math.min(Math.max(S.camera.y, halfH), WORLD_H - halfH) : WORLD_H / 2;
  S.camera.x = cx;
  S.camera.y = cy;
}

let lastFrame = performance.now();
let lastMinimap = 0;
let lastHud = 0;

function frame(now) {
  const dt = Math.min(0.05, (now - lastFrame) / 1000);
  lastFrame = now;

  if (S.started && !S.over && S.map) {
    const me = S.me;

    // 猎人用鼠标瞄准（只用于爪击方向与准星）
    if (S.role === 'hunter' && mouse.active) {
      const wx = S.camera.x + (mouse.x - view.w / 2) / S.camera.zoom;
      const wy = S.camera.y + (mouse.y - view.h / 2) / S.camera.zoom;
      S.aim = { active: true, x: wx, y: wy };
    } else {
      S.aim.active = false;
    }

    const stunned = now < me.stunUntil;
    const hitstop = now < S.hitstopUntil;
    const attacking = now < S.attackLockUntil;
    const locked = stunned || hitstop || attacking;
    const input = locked ? { x: 0, y: 0 } : readMoveInput();

    if (!locked) {
      const speed = meSpeed(now);
      let vx = input.x * speed;
      let vy = input.y * speed;
      if (now < S.dashUntil) {
        vx = S.facing.x * S.dashSpeed;
        vy = S.facing.y * S.dashSpeed;
      }
      const f = forceAt(S.map, me.x, me.y);
      voxelMove((vx + f.fx) * dt, (vy + f.fy) * dt);

      if (now > S.portalCd) {
        const p = portalAt(S.map, me.x, me.y);
        if (p) {
          me.x = p.to.x;
          me.y = p.to.y;
          S.portalCd = now + 1400;
          addEffect('blink', p.to.x, p.to.y, '120,214,230', 480, {
            from: [p.from.x, p.from.y], to: [p.to.x, p.to.y],
          });
          snapCamera();
          toast('穿过传送门');
        }
      }
    }
    me.moving = !attacking && !!(input.x || input.y);

    if (now - S.lastSendAt > 33) {
      S.lastSendAt = now;
      net.send({
        t: 'input',
        x: Math.round(me.x * 100) / 100,
        y: Math.round(me.y * 100) / 100,
        d: Math.round(me.dir * 100) / 100,
        m: me.moving,
      });
    }

    // 自动拾取
    for (const item of S.items.values()) {
      if (item.gone || S.pickPending.has(item.id)) continue;
      if (Math.hypot(item.x - me.x, item.y - me.y) < PICK_RADIUS) {
        S.pickPending.add(item.id);
        net.send({ t: 'pick', id: item.id });
        setTimeout(() => S.pickPending.delete(item.id), 800);
      }
    }
  }

  if (now - S.lastPingAt > 1500 && S.connected) {
    S.lastPingAt = now;
    net.send({ t: 'ping', ts: performance.now() });
  }

  // 对手插值（突进期间加速贴合）
  if (S.rival.visible) {
    const k = Math.min(1, dt * (now < S.rival.attackUntil ? 45 : 13));
    S.rival.x += (S.rival.tx - S.rival.x) * k;
    S.rival.y += (S.rival.ty - S.rival.y) * k;
    const d = Math.hypot(S.rival.x - S.rival.tx, S.rival.y - S.rival.ty);
    if (d < 0.4) {
      S.rival.x = S.rival.tx;
      S.rival.y = S.rival.ty;
    }
  }

  S.camera.zoom = Math.max(1.0, Math.min(1.5, Math.min(view.w, view.h) / 900));
  if (S.map) {
    const k = Math.min(1, dt * 9);
    S.camera.x += (S.me.x - S.camera.x) * k;
    S.camera.y += (S.me.y - S.camera.y) * k;
    clampCamera();
  }

  if (!S.started || S.over) S.aim.active = false;

  S.zoomKick += (1 - S.zoomKick) * Math.min(1, dt * 11);
  S.shake = Math.max(0, S.shake - dt * 2.6);
  flashEl.style.opacity = now < S.flashUntil ? String(((S.flashUntil - now) / 620) * 0.92) : '0';

  S.effects = S.effects.filter((e) => now - e.t0 < e.dur);

  drawGame(ctx, S, view);

  if (S.map && S.started) {
    if (now - lastMinimap > 110) {
      lastMinimap = now;
      drawMinimap(mmCtx, S, minimap);
    }
    if (now - lastHud > 80) {
      lastHud = now;
      updateHud(now);
    }
  }

  requestAnimationFrame(frame);
}

function voxelMove(dx, dy) {
  const me = S.me;
  if (dx) {
    const nx = me.x + dx;
    if (isFree(S.map, nx, me.y, PLAYER_HALF)) me.x = nx;
  }
  if (dy) {
    const ny = me.y + dy;
    if (isFree(S.map, me.x, ny, PLAYER_HALF)) me.y = ny;
  }
}

function updateHud(now) {
  $('timer').textContent = fmtTime(S.remaining);
  $('score-hunter').textContent = String(S.score.hunter);
  $('ping').textContent = S.ping ? `${S.ping} ms` : '-- ms';

  const heldEl = $('item-slot');
  if (S.held) {
    const info = ITEM_INFO[S.held.type];
    heldEl.classList.add('has-item');
    $('item-glyph').textContent = info.glyph;
    $('item-glyph').style.color = info.color;
    $('item-name').textContent = info.name;
    $('item-desc').textContent = info.desc;
  } else {
    heldEl.classList.remove('has-item');
    $('item-glyph').textContent = '·';
    $('item-glyph').style.color = '#9a948a';
    $('item-name').textContent = '没有道具';
    $('item-desc').textContent = '走近发光方块自动拾取';
  }

  const qCd = Math.max(0, S.skillCd - now);
  const dCd = Math.max(0, S.dodgeCd - now);
  const jCd = Math.max(0, S.attackReadyAt - now);
  $('skill-q').classList.toggle('cooling', qCd > 0);
  $('skill-space').classList.toggle('cooling', dCd > 0);
  $('skill-j').classList.toggle('cooling', jCd > 0);
  $('skill-q-cd').textContent = qCd > 0 ? (qCd / 1000).toFixed(1) : '';
  $('skill-space-cd').textContent = dCd > 0 ? (dCd / 1000).toFixed(1) : '';
  $('skill-j-cd').textContent = jCd > 0 ? (jCd / 1000).toFixed(1) : '';
}

// ------------------------------------------------------------------ 菜单交互
// GitHub Pages 等纯静态环境：没有 Node 房间服务器时自动改用 P2P
const FORCE_P2P = location.protocol === 'file:'
  || /\.github\.io$/i.test(location.hostname)
  || new URLSearchParams(location.search).has('p2p');

async function connectGameNet(code) {
  if (FORCE_P2P) {
    $('menu-hint').textContent = code ? '正在通过 P2P 连接房主…' : '正在创建 P2P 房间…';
    const p2p = new P2PNet();
    await p2p.connect(code);
    return p2p;
  }

  // 先探测房间服务器；静态托管（GitHub Pages / 自定义域名）会拿到 404，直接走 P2P
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const res = await fetch('./api/info', { cache: 'no-store', signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error('no-server');
    const info = await res.json();
    if (!info || !info.ok) throw new Error('no-server');
    const ws = new Net();
    await ws.connect();
    return ws;
  } catch {
    $('menu-hint').textContent = code
      ? '没有房间服务器，正在改用 P2P 连接房主…'
      : '没有房间服务器，正在改用 P2P 创建房间…';
    const p2p = new P2PNet();
    await p2p.connect(code);
    return p2p;
  }
}

async function join() {
  if (S.connected) return;
  initAudio();
  const name = ($('name-input').value || '').trim().slice(0, 12) || '玩家';
  const code = ($('code-input').value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  S.name = name;
  S.me.name = name;
  localStorage.setItem('duochase.name', name);

  $('join-btn').disabled = true;
  $('menu-hint').textContent = code ? '正在连接房间…' : '正在创建房间…';
  if (net) net.close();
  net = null;

  let conn;
  try {
    conn = await connectGameNet(code);
  } catch (err) {
    $('join-btn').disabled = false;
    $('menu-hint').textContent = err?.message || '连接失败，请检查房间码或网络后重试';
    return;
  }

  net = conn;
  wireHandlers(conn);
  conn.send({ t: 'join', name, code, skin: S.skin });
}

function leaveToMenu() {
  if (net) {
    net.close();
    net = null;
  }
  S.connected = false;
  S.started = false;
  S.over = false;
  S.map = null;
  S.rival.visible = false;
  S.code = '';
  S.you = null;
  $('hud').classList.add('hidden');
  $('waiting').classList.add('hidden');
  $('result').classList.add('hidden');
  $('menu').classList.remove('hidden');
  $('join-btn').disabled = false;
  $('code-input').value = '';
  $('menu-hint').textContent = '第一个进入者成为逃跑方，第二人成为抓捕方。抓捕方速度更快。';
}

$('join-btn').onclick = join;
$('copy-btn').onclick = async () => {
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  const text = isLocal ? S.code : `${location.origin}${location.pathname}?room=${S.code}`;
  try {
    await navigator.clipboard.writeText(text);
    toast(isLocal ? '房间码已复制' : '邀请链接已复制');
  } catch {
    toast(text, 4000);
  }
};
$('leave-wait').onclick = leaveToMenu;
$('leave-result').onclick = leaveToMenu;
$('rematch-btn').onclick = () => {
  $('result').classList.add('hidden');
  if (net) net.send({ t: 'rematch' });
};

$('name-input').value = S.name;
const initialRoom = new URLSearchParams(location.search).get('room');
if (initialRoom) $('code-input').value = initialRoom.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
$('sound-btn').onclick = toggleMute;
syncSoundButton();
renderSkinUI();
requestAnimationFrame(frame);
