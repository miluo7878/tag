// DUO CHASE 2D — 静态站点 + 房间码中转服务器（零第三方依赖，内置 WebSocket）
// GitHub Pages 模式不使用本文件：浏览器会通过 PeerJS 直连，房主浏览器运行同一套房间逻辑
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { GameRoom, makeRoomCode } from './js/room.js';
import { sanitizeSkin } from './js/skin.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = __dirname;
const PORT = Number(process.env.PORT || 8788);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

const BLOCK = new Set(['server.mjs', 'package.json', 'package-lock.json', 'README.md', '.gitignore', '.nojekyll']);

function resolveStatic(urlPath) {
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const full = path.resolve(ROOT, rel);
  if (!full.startsWith(ROOT + path.sep)) return null;
  if (full.startsWith(path.join(ROOT, 'node_modules' + path.sep))) return null;
  if (full.startsWith(path.join(ROOT, '.git' + path.sep))) return null;
  if (BLOCK.has(path.basename(full))) return null;
  return full;
}

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  if (urlPath === '/api/info') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ok: true, mode: 'ws' }));
    return;
  }
  let filePath = resolveStatic(urlPath);
  if (!filePath) { res.writeHead(404).end('not found'); return; }

  fs.stat(filePath, (err, stat) => {
    if (err || stat.isDirectory()) {
      if (path.extname(urlPath)) { res.writeHead(404).end('not found'); return; }
      filePath = path.join(ROOT, 'index.html');
    }
    fs.readFile(filePath, (readErr, data) => {
      if (readErr) { res.writeHead(404).end('not found'); return; }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'content-type': MIME[ext] || 'application/octet-stream',
        'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
      });
      res.end(data);
    });
  });
});

// ---------------------------------------------------------------- WebSocket
class WSConn {
  constructor(socket) {
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    this.closed = false;
    this.onmessage = null;
    this.onclose = null;
    socket.on('data', (chunk) => this.feed(chunk));
    socket.on('close', () => this.finish());
    socket.on('error', () => this.finish());
  }

  feed(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (!this.closed) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        len = Number(this.buf.readBigUInt64BE(2));
        offset = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (this.buf.length < offset + maskLen + len) return;
      let payload = this.buf.subarray(offset + maskLen, offset + maskLen + len);
      if (masked) {
        const mask = this.buf.subarray(offset, offset + 4);
        const out = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i++) out[i] = payload[i] ^ mask[i & 3];
        payload = out;
      }
      this.buf = this.buf.subarray(offset + maskLen + len);
      if (opcode === 0x8) { this.close(); return; }
      if (opcode === 0x9) { this.sendFrame(0xa, payload); continue; }
      if (opcode === 0xa) continue;
      if ((opcode === 0x1 || opcode === 0x0) && fin) this.onmessage?.(payload.toString('utf8'));
    }
  }

  sendFrame(opcode, payload) {
    if (this.closed) return;
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.alloc(2);
      header[0] = 0x80 | opcode;
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    try { this.socket.write(Buffer.concat([header, payload])); } catch { /* ignore */ }
  }

  send(obj) { this.sendFrame(0x1, Buffer.from(JSON.stringify(obj), 'utf8')); }
  ping() { this.sendFrame(0x9, Buffer.alloc(0)); }

  close() {
    if (this.closed) return;
    this.closed = true;
    const body = Buffer.alloc(2);
    body.writeUInt16BE(1000, 0);
    this.sendFrame(0x8, body);
    this.socket.end();
    this.onclose?.();
  }

  finish() {
    if (this.closed) return;
    this.closed = true;
    this.onclose?.();
  }
}

const clients = new Set();
const rooms = new Map();
let nextPlayerId = 1;

server.on('upgrade', (req, socket) => {
  if ((req.headers.upgrade || '').toLowerCase() !== 'websocket') { socket.destroy(); return; }
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return; }
  const accept = crypto.createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  socket.setNoDelay(true);
  const ws = new WSConn(socket);
  clients.add(ws);

  const player = {
    id: nextPlayerId++,
    name: '玩家',
    skin: sanitizeSkin(null),
    room: null,
    send: (obj) => ws.send(obj),
  };

  ws.onmessage = (text) => {
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    try { handleMessage(player, msg); } catch (err) { console.error('[msg]', err); }
  };
  ws.onclose = () => {
    clients.delete(ws);
    const room = player.room;
    if (!room) return;
    room.removePlayer(player.id);
    if (room.players.size === 0) rooms.delete(room.code);
  };
});

function handleMessage(player, msg) {
  if (!msg || typeof msg !== 'object') return;
  if (!player.room) {
    if (msg.t === 'join') joinRoom(player, msg);
    else if (msg.t === 'ping') player.send({ t: 'pong', ts: msg.ts });
    return;
  }
  if (msg.t === 'join') return;
  player.room.handle(player.id, msg);
}

function joinRoom(player, msg) {
  let code = String(msg.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  let room;

  if (code) {
    room = rooms.get(code);
    if (!room) { player.send({ t: 'error', msg: '房间不存在，检查房间码，或留空创建新房间。' }); return; }
    if (room.players.size >= 2) { player.send({ t: 'error', msg: '房间已满（双人局）。' }); return; }
    if (room.started) { player.send({ t: 'error', msg: '对局进行中，请等结束后再加入。' }); return; }
  } else {
    code = makeRoomCode((c) => rooms.has(c));
    if (!code) { player.send({ t: 'error', msg: '服务器房间已满，请稍后再试。' }); return; }
    room = new GameRoom(code);
    rooms.set(code, room);
  }

  player.name = String(msg.name || '玩家').slice(0, 12).replace(/[<>&]/g, '') || '玩家';
  player.skin = sanitizeSkin(msg.skin);
  player.room = room;

  if (!room.addPlayer(player)) {
    player.room = null;
    if (room.players.size === 0) rooms.delete(room.code);
  }
}

// 20Hz 房间逻辑（抓取 / 计时 / 道具 / 状态同步）
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) room.tick(now);
}, 50);

setInterval(() => {
  for (const ws of clients) ws.ping();
}, 25000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[duo-chase] http://localhost:${PORT}`);
});
