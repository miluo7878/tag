// 程序化地图生成 + 共享物理常量（客户端与服务器共用同一份逻辑）
export const TILE = 44;
export const COLS = 51;
export const ROWS = 51;
export const WORLD_W = TILE * COLS;
export const WORLD_H = TILE * ROWS;

export const RUNNER_SPEED = 214; // 逃跑方基础速度（px/s）
export const HUNTER_SPEED = 248; // 抓人方速度必须更快
export const PLAYER_HALF = 15;   // 固定方块碰撞半宽
export const PICK_RADIUS = 30;   // 道具拾取半径

export const DODGE_MS = 380;         // 闪避无敌时长
export const DODGE_CD = 1600;        // 闪避冷却
export const DODGE_SPEED = 520;      // 闪避位移速度
export const SKILL_CD = { runner: 5600, hunter: 4400 };
export const RUNNER_SKILL_MS = 2200; // 跑者加速持续
export const HUNTER_DASH_MS = 650;   // 猎人 Q 突进持续
export const HUNTER_DASH_SPEED = 560;

// 猎人抓取：原地锁步 → 朝准星方向划出三道爪痕 → 锥形判定
export const ATTACK_CD = 1500;
export const ATTACK_ACTIVE = 190;    // 命中判定窗口
export const ATTACK_LOCK = 280;      // 原地锁步时长（不可移动）
export const ATTACK_RECOVER = 240;   // 落空后的额外硬直
export const ATTACK_RANGE = 136;     // 爪击前伸距离
export const ATTACK_ARC = 0.6;       // 方向点积下限（约 ±53°）
export const ROUND_MS = 75000;
export const CATCHES_TO_WIN = 3;

export const ITEM_TYPES = ['speed', 'shield', 'blink', 'smoke', 'flash'];
export const ITEM_INFO = {
  speed: { name: '疾行药剂', glyph: '»', color: '#3aa7ff', desc: '7 秒内移速 +40%' },
  shield: { name: '护盾模块', glyph: '◇', color: '#22c08a', desc: '抵挡一次抓捕' },
  blink: { name: '相位跳跃', glyph: '⇢', color: '#a163ff', desc: '向朝向瞬移 300px' },
  smoke: { name: '匿踪烟幕', glyph: '≈', color: '#8d98a8', desc: '3 秒内对对手隐身' },
  flash: { name: '闪光弹', glyph: '✷', color: '#ffb020', desc: '让对手短暂致盲' },
};

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const idx = (c, r) => r * COLS + c;

export function makeMap(seed) {
  const rng = mulberry32(seed >>> 0);
  const grid = new Uint8Array(COLS * ROWS).fill(0);

  for (let c = 0; c < COLS; c++) {
    grid[idx(c, 0)] = 1;
    grid[idx(c, ROWS - 1)] = 1;
  }
  for (let r = 0; r < ROWS; r++) {
    grid[idx(0, r)] = 1;
    grid[idx(COLS - 1, r)] = 1;
  }

  // 稀疏障碍：短墙与石柱，保留大片开阔地用于拉扯与突进
  for (let i = 0; i < 40; i++) {
    const horizontal = rng() < 0.5;
    const len = 2 + ((rng() * 5) | 0);
    const thick = rng() < 0.25 ? 2 : 1;
    const w = horizontal ? len : thick;
    const h = horizontal ? thick : len;
    const c0 = 2 + ((rng() * (COLS - w - 4)) | 0);
    const r0 = 2 + ((rng() * (ROWS - h - 4)) | 0);
    for (let r = r0; r < r0 + h; r++) {
      for (let c = c0; c < c0 + w; c++) grid[idx(c, r)] = 1;
    }
  }
  for (let i = 0; i < 14; i++) {
    const c = 2 + ((rng() * (COLS - 4)) | 0);
    const r = 2 + ((rng() * (ROWS - 4)) | 0);
    grid[idx(c, r)] = 1;
  }

  // 只保留最大连通区域，避免出生在封闭口袋里
  const comp = new Int32Array(COLS * ROWS).fill(-1);
  let bestCells = [];
  for (let r = 1; r < ROWS - 1; r++) {
    for (let c = 1; c < COLS - 1; c++) {
      if (grid[idx(c, r)] === 1 || comp[idx(c, r)] !== -1) continue;
      const cells = [];
      const stack = [[c, r]];
      comp[idx(c, r)] = 1;
      while (stack.length) {
        const [cc, rr] = stack.pop();
        cells.push([cc, rr]);
        for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nc = cc + dc;
          const nr = rr + dr;
          if (nc < 1 || nr < 1 || nc >= COLS - 1 || nr >= ROWS - 1) continue;
          if (grid[idx(nc, nr)] === 1 || comp[idx(nc, nr)] !== -1) continue;
          comp[idx(nc, nr)] = 1;
          stack.push([nc, nr]);
        }
      }
      if (cells.length > bestCells.length) bestCells = cells;
    }
  }
  const keep = new Uint8Array(COLS * ROWS);
  for (const [c, r] of bestCells) keep[idx(c, r)] = 1;
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] === 0 && !keep[i]) grid[i] = 1;
  }

  // 出生点：要求周围 2 格开阔，取距离最远的一对
  const openCells = [];
  for (let r = 3; r < ROWS - 3; r++) {
    for (let c = 3; c < COLS - 3; c++) {
      if (grid[idx(c, r)] !== 0) continue;
      let clear = true;
      for (let dr = -2; dr <= 2 && clear; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          if (grid[idx(c + dc, r + dr)] !== 0) { clear = false; break; }
        }
      }
      if (clear) openCells.push([c, r]);
    }
  }
  const spawnPool = openCells.length >= 4 ? openCells : bestCells.filter(([c, r]) => c > 2 && r > 2 && c < COLS - 3 && r < ROWS - 3);
  const pickSpawn = () => spawnPool[(rng() * spawnPool.length) | 0];
  let spawnA = pickSpawn();
  let spawnB = pickSpawn();
  let best = -1;
  for (let i = 0; i < 200; i++) {
    const a = pickSpawn();
    const b = pickSpawn();
    const d = (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
    if (d > best) { best = d; spawnA = a; spawnB = b; }
  }
  const spawns = [
    { x: (spawnA[0] + 0.5) * TILE, y: (spawnA[1] + 0.5) * TILE },
    { x: (spawnB[0] + 0.5) * TILE, y: (spawnB[1] + 0.5) * TILE },
  ];
  const nearSpawn = (c, r) => spawns.some((s) => Math.hypot(s.x - (c + 0.5) * TILE, s.y - (r + 0.5) * TILE) < TILE * 3);

  const floors = [];
  for (let r = 1; r < ROWS - 1; r++) {
    for (let c = 1; c < COLS - 1; c++) {
      if (grid[idx(c, r)] === 0) floors.push([c, r]);
    }
  }
  const pick = () => floors[(rng() * floors.length) | 0];

  // 拉扯地形：泥沼、传送带、引力异常
  const mud = new Uint8Array(COLS * ROWS);
  const conv = new Uint8Array(COLS * ROWS); // 0 无 / 1 上 / 2 右 / 3 下 / 4 左

  for (let i = 0; i < 5; i++) {
    const [cc, cr] = pick();
    if (nearSpawn(cc, cr)) continue;
    const rad = 2.6 + rng() * 2.6;
    for (let r = Math.floor(cr - rad); r <= Math.ceil(cr + rad); r++) {
      for (let c = Math.floor(cc - rad); c <= Math.ceil(cc + rad); c++) {
        if (c < 1 || r < 1 || c >= COLS - 1 || r >= ROWS - 1) continue;
        if (grid[idx(c, r)] !== 0) continue;
        if (Math.hypot(c - cc, r - cr) <= rad) mud[idx(c, r)] = 1;
      }
    }
  }

  for (let i = 0; i < 4; i++) {
    const [sc, sr] = pick();
    const horiz = rng() < 0.5;
    const dirSign = rng() < 0.5 ? -1 : 1;
    const code = horiz ? (dirSign > 0 ? 2 : 4) : (dirSign > 0 ? 3 : 1);
    const len = 9 + ((rng() * 6) | 0);
    const wide = 2;
    for (let step = 0; step < len; step++) {
      for (let w = 0; w < wide; w++) {
        const c = horiz ? sc + step * dirSign : sc;
        const r = horiz ? sr : sr + step * dirSign;
        const cc = horiz ? c : c + w;
        const rr = horiz ? r + w : r;
        if (cc < 1 || rr < 1 || cc >= COLS - 1 || rr >= ROWS - 1) continue;
        if (grid[idx(cc, rr)] === 0) conv[idx(cc, rr)] = code;
      }
    }
  }

  const anomalies = [];
  for (let i = 0; i < 3; i++) {
    const [cc, cr] = pick();
    if (nearSpawn(cc, cr)) continue;
    anomalies.push({
      x: (cc + 0.5) * TILE,
      y: (cr + 0.5) * TILE,
      r: TILE * (4 + rng() * 2.4),
      power: 130 + rng() * 100,
      dir: i === 2 ? -1 : 1,
      phase: rng() * Math.PI * 2,
    });
  }

  // 传送门一对
  let portalA = pick();
  let portalB = pick();
  let pBest = -1;
  for (let i = 0; i < 160; i++) {
    const a = pick();
    const b = pick();
    if (nearSpawn(a[0], a[1]) || nearSpawn(b[0], b[1])) continue;
    const d = (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
    if (d > pBest) { pBest = d; portalA = a; portalB = b; }
  }
  const portals = [{
    a: { x: (portalA[0] + 0.5) * TILE, y: (portalA[1] + 0.5) * TILE },
    b: { x: (portalB[0] + 0.5) * TILE, y: (portalB[1] + 0.5) * TILE },
  }];

  // 道具点
  const items = [];
  const used = new Set();
  for (let i = 0; i < 12; i++) {
    let cell = pick();
    let guard = 0;
    while ((used.has(cell[0] + ',' + cell[1]) || nearSpawn(cell[0], cell[1])) && guard++ < 80) cell = pick();
    used.add(cell[0] + ',' + cell[1]);
    items.push({
      id: i,
      type: ITEM_TYPES[(rng() * ITEM_TYPES.length) | 0],
      x: (cell[0] + 0.5) * TILE,
      y: (cell[1] + 0.5) * TILE,
    });
  }

  return {
    seed, grid, mud, conv, anomalies, portals, spawns, items,
    cols: COLS, rows: ROWS, tile: TILE,
  };
}

export function isWall(map, c, r) {
  if (c < 0 || r < 0 || c >= map.cols || r >= map.rows) return true;
  return map.grid[r * map.cols + c] === 1;
}

// AABB 四角检测，half 为方块半宽
export function isFree(map, x, y, half) {
  const eps = 0.01;
  const c0 = Math.floor((x - half) / TILE);
  const c1 = Math.floor((x + half - eps) / TILE);
  const r0 = Math.floor((y - half) / TILE);
  const r1 = Math.floor((y + half - eps) / TILE);
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      if (isWall(map, c, r)) return false;
    }
  }
  return true;
}

export function tileAt(map, x, y) {
  const c = Math.floor(x / TILE);
  const r = Math.floor(y / TILE);
  if (c < 0 || r < 0 || c >= map.cols || r >= map.rows) return -1;
  return r * map.cols + c;
}

export function speedMulAt(map, x, y) {
  const i = tileAt(map, x, y);
  if (i < 0) return 1;
  return map.mud[i] ? 0.58 : 1;
}

// 地形施加的附加速度（px/s）
export function forceAt(map, x, y) {
  let fx = 0;
  let fy = 0;
  const i = tileAt(map, x, y);
  if (i >= 0) {
    const code = map.conv[i];
    if (code === 1) fy -= 160;
    else if (code === 2) fx += 160;
    else if (code === 3) fy += 160;
    else if (code === 4) fx -= 160;
  }
  for (const a of map.anomalies) {
    const dx = a.x - x;
    const dy = a.y - y;
    const d = Math.hypot(dx, dy);
    if (d < a.r && d > 1) {
      const t = 1 - d / a.r;
      const s = a.power * t * a.dir;
      fx += (dx / d) * s;
      fy += (dy / d) * s;
    }
  }
  return { fx, fy };
}

// 两点之间是否被墙体阻挡（用于爪击命中判定）
export function hasLineOfSight(map, x0, y0, x1, y1) {
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(1, Math.ceil(dist / 10));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const x = x0 + (x1 - x0) * t;
    const y = y0 + (y1 - y0) * t;
    if (isWall(map, Math.floor(x / TILE), Math.floor(y / TILE))) return false;
  }
  return true;
}

export function portalAt(map, x, y) {  for (const p of map.portals) {
    if (Math.hypot(x - p.a.x, y - p.a.y) < 20) return { from: p.a, to: p.b };
    if (Math.hypot(x - p.b.x, y - p.b.y) < 20) return { from: p.b, to: p.a };
  }
  return null;
}

export function portalJump(map, x0, y0, x1, y1) {
  for (const p of map.portals) {
    const nearA0 = Math.hypot(x0 - p.a.x, y0 - p.a.y) < 40;
    const nearB1 = Math.hypot(x1 - p.b.x, y1 - p.b.y) < 60;
    const nearB0 = Math.hypot(x0 - p.b.x, y0 - p.b.y) < 40;
    const nearA1 = Math.hypot(x1 - p.a.x, y1 - p.a.y) < 60;
    if ((nearA0 && nearB1) || (nearB0 && nearA1)) return true;
  }
  return false;
}

export function farthestSpawn(map, fromX, fromY) {
  let best = map.spawns[0];
  let bestD = -1;
  for (const s of map.spawns) {
    const d = Math.hypot(s.x - fromX, s.y - fromY);
    if (d > bestD) { bestD = d; best = s; }
  }
  return best;
}
