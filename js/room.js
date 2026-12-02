// 房间权威逻辑：Node 服务器与 GitHub Pages 房主浏览器共用
import {
  makeMap, isFree, portalJump, farthestSpawn, hasLineOfSight,
  RUNNER_SPEED, HUNTER_SPEED, PICK_RADIUS, ROUND_MS, CATCHES_TO_WIN,
  ITEM_INFO, PLAYER_HALF, DODGE_CD, DODGE_MS, SKILL_CD, RUNNER_SKILL_MS,
  HUNTER_DASH_MS, ATTACK_CD, ATTACK_ACTIVE, ATTACK_LOCK, ATTACK_RANGE,
  ATTACK_ARC, ATTACK_RECOVER,
} from './mapgen.js';
import { sanitizeSkin } from './skin.js';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function makeRoomCode(taken = () => false) {
  for (let attempt = 0; attempt < 80; attempt++) {
    let code = '';
    for (let i = 0; i < 6; i++) code += CODE_ALPHABET[(Math.random() * CODE_ALPHABET.length) | 0];
    if (!taken(code)) return code;
  }
  return null;
}

function pub(p) {
  return { id: p.id, name: p.name, role: p.role, skin: p.skin };
}

function resetPlayerState(p, x, y) {
  p.x = x; p.y = y; p.dir = 0; p.moving = false; p.lastInputAt = Date.now();
  p.held = null; p.shield = false;
  p.invUntil = 0; p.dashUntil = 0; p.speedUntil = 0;
  p.hiddenUntil = 0; p.stunUntil = 0; p.revealUntil = 0;
  p.lastDodge = 0; p.lastSkill = 0;
  p.attackUntil = 0; p.attackHit = false; p.attackReadyAt = 0; p.attackDir = 0; p.attackLockUntil = 0;
}

export class GameRoom {
  constructor(code) {
    this.code = code;
    this.seed = (Math.random() * 0x7fffffff) | 0;
    this.map = makeMap(this.seed);
    this.players = new Map();
    this.items = this.map.items.map((i) => ({ ...i, taken: false, takenAt: 0 }));
    this.score = { runner: 0, hunter: 0 };
    this.started = false;
    this.over = false;
    this.endsAt = 0;
    this.lastCatchAt = 0;
    this.createdAt = Date.now();
  }

  send(p, obj) {
    try { p.send(obj); } catch { /* 传输已关闭 */ }
  }

  broadcast(obj, exceptId) {
    for (const p of this.players.values()) {
      if (p.id === exceptId) continue;
      this.send(p, obj);
    }
  }

  addPlayer(player) {
    if (this.players.size >= 2) {
      this.send(player, { t: 'error', msg: '房间已满（双人局）。' });
      return false;
    }
    if (this.started) {
      this.send(player, { t: 'error', msg: '对局进行中，请等结束后再加入。' });
      return false;
    }
    player.name = String(player.name || '玩家').slice(0, 12).replace(/[<>&]/g, '') || '玩家';
    player.skin = sanitizeSkin(player.skin);
    this.players.set(player.id, player);
    player.role = this.players.size === 1 ? 'runner' : 'hunter';

    const spawn = this.map.spawns[player.role === 'runner' ? 0 : 1];
    resetPlayerState(player, spawn.x, spawn.y);

    this.send(player, {
      t: 'welcome',
      you: player.id,
      code: this.code,
      role: player.role,
      players: [...this.players.values()].map(pub),
    });
    this.broadcast({ t: 'peer', player: pub(player) }, player.id);

    if (this.players.size === 2) this.startRound(false);
    else this.send(player, { t: 'wait', code: this.code, players: [pub(player)] });
    return true;
  }

  removePlayer(id) {
    const player = this.players.get(id);
    if (!player) return;
    this.players.delete(id);
    this.broadcast({ t: 'peerLeft', name: player.name, id });
    if (this.players.size === 0) return;

    this.started = false;
    this.over = false;
    const rest = [...this.players.values()][0];
    rest.role = 'runner';
    const spawn = this.map.spawns[0];
    resetPlayerState(rest, spawn.x, spawn.y);
    this.broadcast({ t: 'wait', code: this.code, players: [pub(rest)] });
  }

  startRound(swapRoles) {
    const players = [...this.players.values()];
    if (players.length < 2) return;

    if (swapRoles) {
      for (const p of players) p.role = p.role === 'runner' ? 'hunter' : 'runner';
    } else {
      players[0].role = 'runner';
      players[1].role = 'hunter';
    }

    this.seed = (Math.random() * 0x7fffffff) | 0;
    this.map = makeMap(this.seed);
    this.items = this.map.items.map((i) => ({ ...i, taken: false, takenAt: 0 }));
    this.score = { runner: 0, hunter: 0 };
    this.started = true;
    this.over = false;
    this.lastCatchAt = 0;
    this.endsAt = Date.now() + ROUND_MS;

    const runner = players.find((p) => p.role === 'runner');
    const hunter = players.find((p) => p.role === 'hunter');
    resetPlayerState(runner, this.map.spawns[0].x, this.map.spawns[0].y);
    resetPlayerState(hunter, this.map.spawns[1].x, this.map.spawns[1].y);

    for (const p of [runner, hunter]) {
      const other = p === runner ? hunter : runner;
      this.send(p, {
        t: 'round',
        seed: this.seed,
        role: p.role,
        spawn: [p.x, p.y],
        opponent: pub(other),
        items: this.items.map((i) => ({ id: i.id, type: i.type, x: i.x, y: i.y })),
        score: this.score,
        endsAt: this.endsAt,
      });
      this.send(p, { t: 'held', item: null });
    }
  }

  endRound(winner) {
    this.over = true;
    this.started = false;
    this.broadcast({ t: 'over', winner, score: this.score });
  }

  handle(playerId, msg) {
    if (!msg || typeof msg !== 'object') return;
    const p = this.players.get(playerId);
    if (!p) return;
    const now = Date.now();

    switch (msg.t) {
      case 'input': {
        if (!this.started || this.over) return;
        if (now < p.attackLockUntil) return;
        if (now < p.stunUntil) return;
        const dt = Math.min(0.25, Math.max(0.001, (now - p.lastInputAt) / 1000));
        p.lastInputAt = now;
        const x = Number(msg.x);
        const y = Number(msg.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;

        const speedBoost = (now < p.speedUntil ? 1.5 : 1);
        const dashBoost = (now < p.dashUntil ? 1.9 : 1);
        const base = p.role === 'hunter' ? HUNTER_SPEED : RUNNER_SPEED;
        const allowed = base * speedBoost * dashBoost * dt * 1.9 + 200 * dt + 18;
        const dist = Math.hypot(x - p.x, y - p.y);
        const jumped = portalJump(this.map, p.x, p.y, x, y);

        if ((dist > allowed && !jumped) || !isFree(this.map, x, y, PLAYER_HALF - 2)) {
          this.send(p, { t: 'correct', x: p.x, y: p.y });
          return;
        }
        p.x = x;
        p.y = y;
        if (Number.isFinite(msg.d)) p.dir = msg.d;
        p.moving = !!msg.m;
        return;
      }

      case 'dodge': {
        if (!this.started || this.over) return;
        if (now - p.lastDodge < DODGE_CD - 120) return;
        p.lastDodge = now;
        p.invUntil = now + DODGE_MS;
        p.dashUntil = now + 240;
        this.broadcast({ t: 'fx', kind: 'dodge', id: p.id, x: p.x, y: p.y });
        return;
      }

      case 'attack': {
        if (!this.started || this.over) return;
        if (p.role !== 'hunter' || now < p.attackReadyAt || now < p.stunUntil) return;
        p.attackReadyAt = now + ATTACK_CD;
        p.attackUntil = now + ATTACK_ACTIVE;
        p.attackLockUntil = now + ATTACK_LOCK;
        p.attackHit = false;
        p.attackDir = Number.isFinite(msg.d) ? msg.d : p.dir;
        this.broadcast({ t: 'attack', id: p.id, x: p.x, y: p.y, d: p.attackDir });
        return;
      }

      case 'skill': {
        if (!this.started || this.over) return;
        const cd = p.role === 'hunter' ? SKILL_CD.hunter : SKILL_CD.runner;
        if (now - p.lastSkill < cd) return;
        p.lastSkill = now;
        if (p.role === 'hunter') {
          p.dashUntil = now + HUNTER_DASH_MS;
          p.revealUntil = now + 3200;
          this.broadcast({ t: 'fx', kind: 'skill', role: 'hunter', id: p.id, x: p.x, y: p.y });
        } else {
          p.speedUntil = now + RUNNER_SKILL_MS;
          this.broadcast({ t: 'fx', kind: 'skill', role: 'runner', id: p.id, x: p.x, y: p.y });
        }
        return;
      }

      case 'pick': {
        if (!this.started || this.over) return;
        const item = this.items.find((i) => i.id === msg.id);
        if (!item || item.taken || p.held) return;
        if (Math.hypot(item.x - p.x, item.y - p.y) > PICK_RADIUS + 45) return;

        item.taken = true;
        item.takenAt = now;
        p.held = { id: item.id, type: item.type };
        this.send(p, { t: 'held', item: p.held });
        this.broadcast({ t: 'itemGone', id: item.id, by: p.id, type: item.type });
        return;
      }

      case 'use': {
        if (!this.started || this.over || !p.held) return;
        const type = p.held.type;
        if (!ITEM_INFO[type]) return;

        if (type === 'blink') {
          const tx = Number(msg.x);
          const ty = Number(msg.y);
          if (!Number.isFinite(tx) || !Number.isFinite(ty)) return;
          if (Math.hypot(tx - p.x, ty - p.y) > 300 || !isFree(this.map, tx, ty, PLAYER_HALF - 2)) return;
          const from = [p.x, p.y];
          p.x = tx;
          p.y = ty;
          p.held = null;
          this.send(p, { t: 'held', item: null });
          this.send(p, { t: 'tp', x: tx, y: ty });
          this.broadcast({ t: 'fx', kind: 'blink', id: p.id, from, to: [tx, ty] });
          return;
        }

        p.held = null;
        this.send(p, { t: 'held', item: null });

        if (type === 'speed') p.speedUntil = Math.max(p.speedUntil, now + 7000);
        else if (type === 'shield') p.shield = true;
        else if (type === 'smoke') p.hiddenUntil = now + 3000;
        else if (type === 'flash') this.broadcast({ t: 'fx', kind: 'flash', id: p.id });

        this.broadcast({ t: 'fx', kind: 'item', item: type, id: p.id, x: p.x, y: p.y });
        return;
      }

      case 'rematch': {
        if (this.started) return;
        if (this.players.size < 2) return;
        this.startRound(true);
        return;
      }

      case 'ping': {
        this.send(p, { t: 'pong', ts: msg.ts });
        return;
      }

      default:
        return;
    }
  }

  tick(now) {
    if (this.players.size < 2) return;

    for (const item of this.items) {
      if (item.taken && now - item.takenAt > 15000) {
        item.taken = false;
        item.takenAt = 0;
        this.broadcast({ t: 'itemOn', id: item.id });
      }
    }

    if (!this.started) return;

    if (!this.over && now >= this.endsAt) this.endRound('runner');
    if (this.over) return;

    const players = [...this.players.values()];
    const runner = players.find((p) => p.role === 'runner');
    const hunter = players.find((p) => p.role === 'hunter');

    // 爪击判定：锥形范围 + 墙体遮挡
    if (runner && hunter && hunter.attackUntil && !hunter.attackHit) {
      const dx = runner.x - hunter.x;
      const dy = runner.y - hunter.y;
      const d = Math.hypot(dx, dy);
      const dot = d > 0.001
        ? (dx * Math.cos(hunter.attackDir) + dy * Math.sin(hunter.attackDir)) / d
        : 1;
      if (d < ATTACK_RANGE && dot > ATTACK_ARC
        && hasLineOfSight(this.map, hunter.x, hunter.y, runner.x, runner.y)) {
        hunter.attackHit = true;
        hunter.attackUntil = 0;
        if (now < runner.invUntil) {
          hunter.stunUntil = now + 500;
          this.broadcast({ t: 'fx', kind: 'dodgeBlock', id: hunter.id, x: hunter.x, y: hunter.y });
          this.broadcast({ t: 'attackEnd', id: hunter.id, x: hunter.x, y: hunter.y, hit: false, dodged: true, d: hunter.attackDir });
        } else if (runner.shield) {
          runner.shield = false;
          hunter.stunUntil = now + 620;
          this.broadcast({ t: 'fx', kind: 'shieldBreak', id: runner.id, x: runner.x, y: runner.y });
          this.broadcast({ t: 'attackEnd', id: hunter.id, x: hunter.x, y: hunter.y, hit: false, blocked: true, d: hunter.attackDir });
        } else {
          const hitX = runner.x;
          const hitY = runner.y;
          this.score.hunter += 1;
          hunter.stunUntil = now + 620;
          const sp = farthestSpawn(this.map, hunter.x, hunter.y);
          runner.x = sp.x;
          runner.y = sp.y;
          runner.invUntil = now + 1500;
          runner.dashUntil = 0;
          runner.attackUntil = 0;
          this.broadcast({
            t: 'hit',
            victim: runner.id,
            by: hunter.id,
            x: hitX,
            y: hitY,
            dir: hunter.attackDir,
            respawn: [sp.x, sp.y],
            score: this.score,
            count: this.score.hunter,
          });
          if (this.score.hunter >= CATCHES_TO_WIN) this.endRound('hunter');
        }
      }
    }

    if (hunter && hunter.attackUntil && now >= hunter.attackUntil) {
      hunter.attackUntil = 0;
      hunter.stunUntil = Math.max(hunter.stunUntil, now + ATTACK_RECOVER);
      this.broadcast({ t: 'attackEnd', id: hunter.id, x: hunter.x, y: hunter.y, hit: false, d: hunter.attackDir });
    }

    if (this.over) return;

    this.broadcast({
      t: 's',
      timer: Math.max(0, this.endsAt - now),
      score: this.score,
      over: this.over,
      p: [...this.players.values()].map((pl) => [
        pl.id,
        Math.round(pl.x * 10) / 10,
        Math.round(pl.y * 10) / 10,
        Math.round(pl.dir * 100) / 100,
        this.flags(pl, now),
      ]),
    });
  }

  flags(p, now) {
    return (p.moving ? 1 : 0)
      | (now < p.invUntil ? 2 : 0)
      | (now < p.hiddenUntil ? 4 : 0)
      | (p.shield ? 8 : 0)
      | (now < p.stunUntil ? 16 : 0)
      | (now < p.dashUntil ? 32 : 0)
      | (now < p.attackLockUntil ? 64 : 0);
  }
}
