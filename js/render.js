// 2D 渲染：地图、拉扯地形、方块角色、道具与特效
import { TILE, WORLD_W, WORLD_H, ITEM_INFO, ATTACK_RANGE } from './mapgen.js';

const ROLE_COLOR = { runner: '#1f9d68', hunter: '#dd4a3f' };

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.max(0, Math.min(255, ((n >> 16) & 255) + amt));
  const g = Math.max(0, Math.min(255, ((n >> 8) & 255) + amt));
  const b = Math.max(0, Math.min(255, (n & 255) + amt));
  return `rgb(${r},${g},${b})`;
}

const hash = (c, r) => ((c * 73856093) ^ (r * 19349663)) >>> 0;

function drawFloorTile(ctx, c, r) {
  const h = hash(c, r) % 7;
  const tints = ['#eae4d8', '#e7e1d4', '#ece6da', '#e5dfd2'];
  ctx.fillStyle = tints[h % 4];
  ctx.fillRect(c * TILE, r * TILE, TILE, TILE);
}

function drawWallTile(ctx, c, r) {
  const x = c * TILE;
  const y = r * TILE;
  ctx.fillStyle = '#7c7565';
  ctx.fillRect(x, y, TILE, TILE);
  ctx.fillStyle = '#8d8574';
  ctx.fillRect(x + 2, y + 2, TILE - 4, TILE - 8);
  ctx.fillStyle = 'rgba(40,34,24,0.16)';
  ctx.fillRect(x + 2, y + TILE - 7, TILE - 4, 5);
}

function drawConveyor(ctx, x, y, code, now) {
  const tint = 'rgba(96,146,182,0.30)';
  ctx.fillStyle = tint;
  ctx.fillRect(x, y, TILE, TILE);
  const shift = (now / 90) % TILE;
  ctx.save();
  ctx.translate(x + TILE / 2, y + TILE / 2);
  const rot = code === 1 ? Math.PI : code === 2 ? -Math.PI / 2 : code === 3 ? 0 : Math.PI / 2;
  ctx.rotate(rot);
  ctx.strokeStyle = 'rgba(53,104,140,0.75)';
  ctx.lineWidth = 2.6;
  ctx.lineCap = 'round';
  for (let i = -1; i <= 1; i++) {
    const oy = ((shift + i * (TILE / 2)) % TILE) - TILE / 2;
    ctx.beginPath();
    ctx.moveTo(-8, oy - 5);
    ctx.lineTo(0, oy + 3);
    ctx.lineTo(8, oy - 5);
    ctx.stroke();
  }
  ctx.restore();
}

function drawAnomaly(ctx, a, now) {
  const g = ctx.createRadialGradient(a.x, a.y, a.r * 0.15, a.x, a.y, a.r);
  const base = a.dir > 0 ? '138,96,214' : '52,168,180';
  g.addColorStop(0, `rgba(${base},0.34)`);
  g.addColorStop(0.55, `rgba(${base},0.18)`);
  g.addColorStop(1, `rgba(${base},0)`);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(a.x, a.y, a.r, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.translate(a.x, a.y);
  ctx.rotate(now / 1600 * (a.dir > 0 ? 1 : -1) + a.phase);
  ctx.strokeStyle = `rgba(${base},0.55)`;
  ctx.lineWidth = 2;
  ctx.setLineDash([10, 12]);
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.arc(0, 0, a.r * (0.38 + i * 0.24), 0, Math.PI * 1.5);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.restore();

  // 向心粒子
  for (let i = 0; i < 9; i++) {
    const seed = (i * 97) / 13;
    const t = ((now / 1800 + seed) % 1);
    const ang = seed * Math.PI * 2 + t * 2.4;
    const rad = a.r * (a.dir > 0 ? 1 - t : t);
    const px = a.x + Math.cos(ang) * rad;
    const py = a.y + Math.sin(ang) * rad;
    ctx.fillStyle = `rgba(${base},${0.55 * (1 - Math.abs(t - 0.5) * 1.4)})`;
    ctx.beginPath();
    ctx.arc(px, py, 2.4, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawPortal(ctx, p, now) {
  for (const [pos, color] of [[p.a, '86,196,214'], [p.b, '214,120,196']]) {
    const pulse = 1 + Math.sin(now / 260) * 0.08;
    const r = 17 * pulse;
    ctx.save();
    ctx.translate(pos.x, pos.y);
    ctx.rotate(now / 900);
    ctx.strokeStyle = `rgba(${color},0.9)`;
    ctx.lineWidth = 3;
    roundRect(ctx, -r, -r, r * 2, r * 2, 6);
    ctx.stroke();
    ctx.strokeStyle = `rgba(${color},0.35)`;
    ctx.lineWidth = 6;
    roundRect(ctx, -r * 0.6, -r * 0.6, r * 1.2, r * 1.2, 4);
    ctx.stroke();
    ctx.restore();
  }
}

// 方块角色。half 为半宽，skin 为自定义外观
export function drawBlock(ctx, x, y, half, skin, opts = {}) {
  const size = half * 2;
  const alpha = opts.alpha ?? 1;
  const dir = opts.dir ?? Math.PI / 2;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);

  ctx.fillStyle = 'rgba(62,52,36,0.20)';
  ctx.beginPath();
  ctx.ellipse(0, half - 1, half * 0.92, half * 0.3, 0, 0, Math.PI * 2);
  ctx.fill();

  const grad = ctx.createLinearGradient(0, -half, 0, half);
  grad.addColorStop(0, shade(skin.color, 46));
  grad.addColorStop(0.55, skin.color);
  grad.addColorStop(1, shade(skin.color, -34));
  ctx.fillStyle = grad;
  roundRect(ctx, -half, -half, size, size, Math.max(4, half * 0.32));
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(35,28,18,0.42)';
  ctx.stroke();

  // 图案
  ctx.save();
  roundRect(ctx, -half, -half, size, size, Math.max(4, half * 0.32));
  ctx.clip();
  if (skin.pattern === 'stripe') {
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = Math.max(2, half * 0.22);
    for (let i = -size; i < size * 2; i += half * 0.9) {
      ctx.beginPath();
      ctx.moveTo(-half + i, -half);
      ctx.lineTo(-half + i - size, half);
      ctx.stroke();
    }
  } else if (skin.pattern === 'checker') {
    ctx.fillStyle = 'rgba(255,255,255,0.24)';
    const cell = size / 2;
    for (let i = 0; i < 4; i++) {
      if ((i + Math.floor(i / 2)) % 2 === 0) continue;
      ctx.fillRect(-half + (i % 2) * cell, -half + Math.floor(i / 2) * cell, cell, cell);
    }
  } else if (skin.pattern === 'frame') {
    ctx.strokeStyle = 'rgba(255,255,255,0.42)';
    ctx.lineWidth = Math.max(2, half * 0.14);
    roundRect(ctx, -half * 0.62, -half * 0.62, size * 0.62, size * 0.62, half * 0.2);
    ctx.stroke();
  }
  ctx.restore();

  // 朝向小缺口
  ctx.save();
  ctx.rotate(dir);
  ctx.fillStyle = 'rgba(255,255,255,0.7)';
  ctx.beginPath();
  ctx.moveTo(half - 1, 0);
  ctx.lineTo(half - 7, -4.5);
  ctx.lineTo(half - 7, 4.5);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // 图标
  ctx.fillStyle = 'rgba(255,255,255,0.96)';
  ctx.font = `600 ${Math.round(half * 1.15)}px "Segoe UI", "Microsoft YaHei", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0,0,0,0.35)';
  ctx.shadowBlur = 3;
  ctx.fillText(skin.icon, 0, half * 0.06);
  ctx.shadowBlur = 0;

  ctx.restore();
}

function drawStatusRings(ctx, p, half, now) {
  if (p.invuln) {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(now / 300);
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.lineWidth = 2.4;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.arc(0, 0, half + 8, 0, Math.PI * 1.7);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }
  if (p.shield) {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.strokeStyle = 'rgba(68,205,178,0.95)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const ang = (Math.PI / 3) * i + now / 1400;
      const px = Math.cos(ang) * (half + 11);
      const py = Math.sin(ang) * (half + 11);
      i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
  }
}

function drawNameTag(ctx, p, half) {
  const label = `${p.name}`;
  ctx.font = '600 12px "Segoe UI", "Microsoft YaHei", sans-serif';
  const w = ctx.measureText(label).width + 20;
  const y = p.y - half - 12;
  ctx.fillStyle = 'rgba(255,255,255,0.82)';
  roundRect(ctx, p.x - w / 2, y - 13, w, 20, 7);
  ctx.fill();
  ctx.fillStyle = ROLE_COLOR[p.role] || '#333';
  ctx.beginPath();
  ctx.arc(p.x - w / 2 + 8, y - 3, 3.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#332e24';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, p.x - w / 2 + 14, y - 2);
}

function drawItem(ctx, item, now) {
  const bob = Math.sin(now / 420 + item.id) * 3;
  const y = item.y + bob;
  const info = ITEM_INFO[item.type];
  ctx.save();
  ctx.translate(item.x, y);
  ctx.rotate(now / 1400);
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  roundRect(ctx, -13, -13, 26, 26, 7);
  ctx.fill();
  ctx.strokeStyle = info.color;
  ctx.lineWidth = 2.6;
  ctx.stroke();
  ctx.restore();

  ctx.save();
  ctx.translate(item.x, y);
  ctx.fillStyle = info.color;
  ctx.font = '700 15px "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(info.glyph, 0, 1);
  ctx.restore();

  ctx.strokeStyle = `${info.color}55`;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(item.x, y, 20 + Math.sin(now / 380 + item.id) * 2, 0, Math.PI * 2);
  ctx.stroke();
}

function drawEffect(ctx, e, now) {
  const t = Math.min(1, (now - e.t0) / e.dur);
  const alpha = 1 - t;
  const color = e.color || '255,255,255';
  ctx.save();
  ctx.globalAlpha = alpha;

  if (e.kind === 'text') {
    const pop = 1.55 - Math.min(1, t * 3.2) * 0.55;
    ctx.translate(e.x, e.y);
    ctx.scale(pop, pop);
    ctx.font = `900 ${e.size || 40}px "Segoe UI", "Microsoft YaHei", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 7;
    ctx.strokeStyle = 'rgba(255,250,242,0.95)';
    ctx.strokeText(e.text, 0, 0);
    ctx.fillStyle = `rgb(${color})`;
    ctx.fillText(e.text, 0, 0);
  } else if (e.kind === 'claw') {
    drawClaw(ctx, e, t);
  } else if (e.kind === 'crack') {
    drawCrack(ctx, e, t);
  } else if (e.kind === 'impact') {
    drawImpact(ctx, e, t, color);
  } else if (e.kind === 'whiff') {
    ctx.strokeStyle = `rgba(255,255,255,${alpha * 0.7})`;
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 7]);
    ctx.beginPath();
    ctx.arc(e.x, e.y, 20 + t * 34, (e.dir || 0) - 0.9, (e.dir || 0) + 0.9);
    ctx.stroke();
    ctx.setLineDash([]);
  } else if (e.kind === 'blink' && e.from && e.to) {
    ctx.strokeStyle = `rgba(${color},${alpha * 0.9})`;
    ctx.lineWidth = 4 * (1 - t) + 1;
    ctx.beginPath();
    ctx.moveTo(e.from[0], e.from[1]);
    ctx.lineTo(e.to[0], e.to[1]);
    ctx.stroke();
  } else {
    const r = 14 + t * (e.size || 46);
    ctx.strokeStyle = `rgba(${color},${alpha})`;
    ctx.lineWidth = 3 * (1 - t) + 1;
    ctx.beginPath();
    ctx.arc(e.x, e.y, r, 0, Math.PI * 2);
    ctx.stroke();
    if (e.glyph) {
      ctx.fillStyle = `rgba(${color},${alpha})`;
      ctx.font = '700 16px "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(e.glyph, e.x, e.y - t * 26);
    }
  }
  ctx.restore();
}

// 原地爪击：三道细长菱形爪刃（前端尖、根部窄）+ 抓痕裂缝
function drawClaw(ctx, e, t) {
  const fade = 1 - t * 0.6;
  const dir = e.dir || 0;
  const reach = e.range || 136;
  const grow = Math.min(1, t * 5);
  const tipLen = 36 + (reach - 36) * (0.7 + grow * 0.3);

  ctx.save();
  ctx.translate(e.x, e.y);
  ctx.rotate(dir);
  ctx.lineJoin = 'miter';

  for (let i = -1; i <= 1; i++) {
    const spread = 17 + t * 16;
    const y = i * spread;
    const tipY = y * 1.35 + i * 4;
    const frontX = tipLen + (i === 0 ? 16 : i === -1 ? 4 : -12);
    const backX = 9 + (i === 0 ? 0 : 5);
    const midX = backX + (frontX - backX) * 0.46;
    const halfW = (13 - Math.abs(i) * 2.4) * (1 - t * 0.45);

    // 细长菱形：后尖 → 中部最宽 → 前尖
    ctx.beginPath();
    ctx.moveTo(backX, y);
    ctx.lineTo(midX, y - halfW);
    ctx.lineTo(frontX, tipY);
    ctx.lineTo(midX, y + halfW);
    ctx.closePath();

    const g = ctx.createLinearGradient(backX, y, frontX, tipY);
    g.addColorStop(0, `rgba(60,2,0,${fade * 0.75})`);
    g.addColorStop(0.35, `rgba(180,10,6,${fade * 0.95})`);
    g.addColorStop(0.72, `rgba(248,48,26,${fade})`);
    g.addColorStop(0.92, `rgba(255,150,110,${fade})`);
    g.addColorStop(1, `rgba(255,255,250,${fade})`);
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = `rgba(40,1,0,${fade * 0.95})`;
    ctx.lineWidth = 3;
    ctx.stroke();

    // 白热刀芯（更细的菱形）
    ctx.beginPath();
    ctx.moveTo(backX + 7, y);
    ctx.lineTo(midX, y - halfW * 0.24);
    ctx.lineTo(frontX - 3, tipY);
    ctx.lineTo(midX, y + halfW * 0.24);
    ctx.closePath();
    ctx.fillStyle = `rgba(255,255,252,${fade})`;
    ctx.fill();
  }

  // 尖端飞屑
  ctx.strokeStyle = `rgba(255,150,110,${fade})`;
  ctx.lineWidth = 2.2;
  for (let i = 0; i < 10; i++) {
    const ang = -0.6 + i * 0.135;
    const rt = tipLen * (0.75 + ((i * 41) % 28) / 100);
    const px = Math.cos(ang) * rt;
    const py = Math.sin(ang) * rt + (i % 2 ? 10 : -10) * (1 - t);
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px + 10, py + (i % 2 ? 7 : -7));
    ctx.stroke();
  }
  ctx.restore();
}

// 抓痕裂缝：三道锯齿状暗红裂缝，比爪刃停留更久
function drawCrack(ctx, e, t) {
  const a = Math.pow(1 - t, 1.1) * 0.95;
  const dir = e.dir || 0;
  const reach = e.range || 136;
  ctx.save();
  ctx.translate(e.x, e.y);
  ctx.rotate(dir);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'miter';

  for (let i = -1; i <= 1; i++) {
    const off = i * 29;
    const end = reach * (0.82 + (i === 0 ? 0.18 : i === -1 ? 0.02 : -0.06));
    const segs = 5;
    ctx.strokeStyle = `rgba(38,2,0,${a * 0.85})`;
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.moveTo(14, off);
    for (let s = 1; s <= segs; s++) {
      const x = 14 + (end + 16 - 14) * (s / segs);
      const y = off * (1 + s * 0.1) + (s % 2 ? 5 : -5);
      ctx.lineTo(x, y);
    }
    ctx.stroke();

    ctx.strokeStyle = `rgba(255,180,150,${a * 0.5})`;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(16, off);
    ctx.lineTo(end + 10, off * 1.35 + (i % 2 ? 4 : -4));
    ctx.stroke();

    // 分支裂缝
    ctx.strokeStyle = `rgba(44,3,1,${a * 0.7})`;
    ctx.lineWidth = 2.4;
    const bx = 14 + (end - 14) * 0.62;
    ctx.beginPath();
    ctx.moveTo(bx, off * 1.05);
    ctx.lineTo(bx + 12, off * 1.05 + (i % 2 ? 15 : -15));
    ctx.stroke();
  }
  ctx.restore();
}

// 命中爆发：冲击环 + 飞散碎片
function drawImpact(ctx, e, t, color) {
  const a = 1 - t;
  ctx.save();
  ctx.translate(e.x, e.y);
  ctx.strokeStyle = `rgba(${color},${a})`;
  ctx.lineWidth = 8 * (1 - t) + 1;
  ctx.beginPath();
  ctx.arc(0, 0, 18 + t * 82, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = `rgba(230,44,32,${a * 0.85})`;
  ctx.lineWidth = 4 * (1 - t) + 1;
  ctx.beginPath();
  ctx.arc(0, 0, 10 + t * 58, 0, Math.PI * 2);
  ctx.stroke();
  for (let i = 0; i < 10; i++) {
    const ang = (Math.PI * 2 * i) / 10 + 0.3;
    const r0 = 20 + t * 46;
    const r1 = r0 + 18 * (1 - t) + 6;
    ctx.strokeStyle = `rgba(255,${170 + i * 6},${150},${a})`;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(Math.cos(ang) * r0, Math.sin(ang) * r0);
    ctx.lineTo(Math.cos(ang) * r1, Math.sin(ang) * r1);
    ctx.stroke();
  }
  ctx.restore();
}

// 准星与瞄准方向提示
function drawAim(ctx, S, now) {
  const { x, y } = S.aim;
  const rgb = S.role === 'hunter' ? '221,74,63' : '31,157,104';
  ctx.save();
  ctx.strokeStyle = `rgba(${rgb},0.22)`;
  ctx.lineWidth = 1.4;
  ctx.setLineDash([5, 9]);
  ctx.beginPath();
  ctx.moveTo(S.me.x, S.me.y);
  ctx.lineTo(x, y);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.translate(x, y);
  ctx.rotate(now / 900);
  ctx.strokeStyle = `rgba(${rgb},0.9)`;
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.arc(0, 0, 10, 0.25, Math.PI * 1.6);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, 2.6, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function drawIdle(ctx, w, h, now) {
  ctx.save();
  ctx.strokeStyle = 'rgba(120,108,86,0.10)';
  ctx.lineWidth = 1;
  const gap = 46;
  const off = (now / 120) % gap;
  for (let x = -gap + off; x < w; x += gap) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
  }
  for (let y = -gap + off; y < h; y += gap) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
  }
  ctx.restore();
}

export function drawGame(ctx, S, view) {
  const { w, h, dpr } = view;
  const now = performance.now();

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#f5f2eb');
  bg.addColorStop(1, '#e4ddcf');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  if (!S.map) {
    drawIdle(ctx, w, h, now);
    return;
  }

  const map = S.map;
  const zoom = S.camera.zoom * (S.zoomKick || 1);
  const camX = S.camera.x + (S.shake ? (Math.random() - 0.5) * S.shake * 24 : 0);
  const camY = S.camera.y + (S.shake ? (Math.random() - 0.5) * S.shake * 24 : 0);
  const left = camX - w / (2 * zoom);
  const top = camY - h / (2 * zoom);

  ctx.save();
  ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, 0, 0);
  ctx.translate(-left, -top);

  const x0 = Math.max(0, Math.floor(left / TILE) - 1);
  const y0 = Math.max(0, Math.floor(top / TILE) - 1);
  const x1 = Math.min(map.cols - 1, Math.ceil((left + w / zoom) / TILE) + 1);
  const y1 = Math.min(map.rows - 1, Math.ceil((top + h / zoom) / TILE) + 1);

  for (let r = y0; r <= y1; r++) {
    for (let c = x0; c <= x1; c++) {
      if (map.grid[r * map.cols + c]) drawWallTile(ctx, c, r);
      else drawFloorTile(ctx, c, r);
    }
  }

  for (let r = y0; r <= y1; r++) {
    for (let c = x0; c <= x1; c++) {
      const i = r * map.cols + c;
      if (map.grid[i]) continue;
      if (map.mud[i]) {
        ctx.fillStyle = 'rgba(150,120,64,0.30)';
        ctx.fillRect(c * TILE, r * TILE, TILE, TILE);
        ctx.fillStyle = 'rgba(120,94,46,0.22)';
        ctx.beginPath();
        ctx.arc(c * TILE + TILE * 0.5, r * TILE + TILE * 0.5, TILE * 0.22, 0, Math.PI * 2);
        ctx.fill();
      }
      if (map.conv[i]) drawConveyor(ctx, c * TILE, r * TILE, map.conv[i], now);
    }
  }

  for (const a of map.anomalies) {
    if (a.x + a.r < left || a.x - a.r > left + w / zoom) continue;
    if (a.y + a.r < top || a.y - a.r > top + h / zoom) continue;
    drawAnomaly(ctx, a, now);
  }

  for (const p of map.portals) drawPortal(ctx, p, now);

  S.items.forEach((item) => {
    if (!item.gone) drawItem(ctx, item, now);
  });

  const rival = S.rival;
  const rivalHidden = rival.hiddenUntil > now;
  const revealed = S.revealUntil > now;
  if (rival.visible && (!rivalHidden || revealed)) {
    if (rival.role === 'hunter') {
      ctx.strokeStyle = 'rgba(221,74,63,0.22)';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 7]);
      ctx.beginPath();
      ctx.arc(rival.x, rival.y, ATTACK_RANGE, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    drawBlock(ctx, rival.x, rival.y, rival.half, rival.skin, {
      dir: rival.dir,
      alpha: rivalHidden && revealed ? 0.55 : 1,
    });
    drawStatusRings(ctx, rival, rival.half, now);
    drawNameTag(ctx, rival, rival.half);
    if (now < rival.attackUntil) drawAttackAura(ctx, rival, now);
  }

  const me = S.me;
  drawBlock(ctx, me.x, me.y, me.half, S.skin, {
    dir: me.dir,
    alpha: me.hiddenUntil > now ? 0.5 : 1,
  });
  drawStatusRings(ctx, me, me.half, now);
  drawNameTag(ctx, me, me.half);

  for (const e of S.effects) drawEffect(ctx, e, now);

  if (S.aim && S.aim.active) drawAim(ctx, S, now);

  ctx.restore();

  drawHitFlash(ctx, S, w, h, now);
  drawDangerVignette(ctx, S, w, h, now);
  drawOffscreenArrow(ctx, S, { w, h, zoom, camX, camY });
}

// 命中时的全屏红色冲击
function drawHitFlash(ctx, S, w, h, now) {
  if (!S.hitFlashUntil || now > S.hitFlashUntil) return;
  const a = ((S.hitFlashUntil - now) / 240) * 0.34;
  const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.08, w / 2, h / 2, Math.max(w, h) * 0.68);
  g.addColorStop(0, `rgba(255,64,32,${a * 0.3})`);
  g.addColorStop(1, `rgba(140,8,4,${a})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

function drawAttackAura(ctx, p, now) {
  const dir = p.attackDir ?? p.dir;
  const a = 0.5 + Math.sin(now / 60) * 0.2;
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(dir);
  ctx.strokeStyle = `rgba(226,52,40,${a})`;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(0, 0, p.half + 11, -0.72, 0.72);
  ctx.stroke();
  ctx.strokeStyle = `rgba(226,52,40,${a * 0.5})`;
  ctx.lineWidth = 1.6;
  for (let i = -1; i <= 1; i++) {
    ctx.beginPath();
    ctx.moveTo(p.half + 12, i * 6);
    ctx.lineTo(p.half + 30, i * 11);
    ctx.stroke();
  }
  ctx.restore();
}

// 猎人靠近时给跑者的危险暗角
function drawDangerVignette(ctx, S, w, h, now) {
  if (S.role !== 'runner' || !S.rival.visible) return;
  const d = Math.hypot(S.rival.x - S.me.x, S.rival.y - S.me.y);
  const danger = Math.max(0, 1 - d / 420);
  if (danger <= 0.02) return;
  const pulse = 0.7 + Math.sin(now / 160) * 0.3;
  const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.22, w / 2, h / 2, Math.max(w, h) * 0.7);
  g.addColorStop(0, 'rgba(200,30,24,0)');
  g.addColorStop(1, `rgba(198,26,20,${(0.2 + danger * 0.5) * pulse})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

function drawOffscreenArrow(ctx, S, view) {
  const { w, h, zoom, camX, camY } = view;
  const rival = S.rival;
  if (!rival.visible) return;
  const sx = (rival.x - camX) * zoom + w / 2;
  const sy = (rival.y - camY) * zoom + h / 2;
  if (sx > 20 && sx < w - 20 && sy > 20 && sy < h - 20) return;

  const cx = w / 2;
  const cy = h / 2;
  const ang = Math.atan2(sy - cy, sx - cx);
  const rx = Math.min(w / 2 - 42, Math.abs(Math.cos(ang)) > 0.001 ? Math.abs((w / 2 - 42) / Math.cos(ang)) : 1e9);
  const ry = Math.min(h / 2 - 42, Math.abs(Math.sin(ang)) > 0.001 ? Math.abs((h / 2 - 42) / Math.sin(ang)) : 1e9);
  const dist = Math.min(rx, ry);
  const px = cx + Math.cos(ang) * dist;
  const py = cy + Math.sin(ang) * dist;

  ctx.save();
  ctx.translate(px, py);
  ctx.rotate(ang);
  ctx.fillStyle = 'rgba(221,74,63,0.85)';
  ctx.beginPath();
  ctx.moveTo(14, 0);
  ctx.lineTo(-8, -8);
  ctx.lineTo(-8, 8);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export function drawMinimap(ctx, S, canvas) {
  const map = S.map;
  if (!map) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  roundRect(ctx, 0, 0, w, h, 10);
  ctx.fill();

  const sx = w / WORLD_W;
  const sy = h / WORLD_H;
  const step = 1;
  for (let r = 0; r < map.rows; r += step) {
    for (let c = 0; c < map.cols; c += step) {
      if (!map.grid[r * map.cols + c]) continue;
      ctx.fillStyle = 'rgba(110,102,84,0.35)';
      ctx.fillRect(c * TILE * sx, r * TILE * sy, TILE * sx * step, TILE * sy * step);
    }
  }
  for (const a of map.anomalies) {
    ctx.fillStyle = a.dir > 0 ? 'rgba(138,96,214,0.5)' : 'rgba(52,168,180,0.5)';
    ctx.beginPath();
    ctx.arc(a.x * sx, a.y * sy, Math.max(3, a.r * sx), 0, Math.PI * 2);
    ctx.fill();
  }
  for (const p of map.portals) {
    ctx.fillStyle = 'rgba(86,196,214,0.9)';
    ctx.fillRect(p.a.x * sx - 2, p.a.y * sy - 2, 4, 4);
    ctx.fillStyle = 'rgba(214,120,196,0.9)';
    ctx.fillRect(p.b.x * sx - 2, p.b.y * sy - 2, 4, 4);
  }

  const dot = (p, color) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(p.x * sx, p.y * sy, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 1;
    ctx.stroke();
  };
  if (S.rival.visible) dot(S.rival, ROLE_COLOR[S.rival.role] || '#333');
  dot(S.me, ROLE_COLOR[S.role] || '#333');
}

export function drawSkinPreview(canvas, skin) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const size = canvas.clientWidth || 96;
  canvas.width = size * dpr;
  canvas.height = size * dpr;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size, size);
  drawBlock(ctx, size / 2, size / 2 + 4, size * 0.3, skin, { dir: -Math.PI / 2 });
}
