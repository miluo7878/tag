// GitHub Pages 静态模式：PeerJS 房主权威 P2P 联机
// 房主浏览器运行 GameRoom，另一位玩家通过 WebRTC 数据通道接入
import { GameRoom, makeRoomCode } from './room.js';

const PEER_PREFIX = 'duochase-';
const HOST_ID = 1;
const GUEST_ID = 2;

export class P2PNet {
  constructor() {
    this.handlers = new Map();
    this.peer = null;
    this.conn = null;
    this.room = null;
    this.id = null;
    this.host = false;
    this.connected = false;
    this.localPlayer = null;
    this.remoteId = null;
    this.tickTimer = 0;
    this.closed = false;
  }

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(fn);
    return this;
  }

  emit(type, payload) {
    for (const fn of this.handlers.get(type) ?? []) fn(payload);
  }

  connect(code) {
    this.closed = false;
    if (code) return this.joinRoom(code);
    return this.hostRoom();
  }

  hostRoom() {
    return new Promise((resolve, reject) => {
      if (typeof window.Peer !== 'function') {
        reject(new Error('PeerJS 未加载'));
        return;
      }
      let attempts = 5;
      const start = () => {
        const code = makeRoomCode();
        if (!code) { reject(new Error('无法生成房间码')); return; }
        const peer = new window.Peer(PEER_PREFIX + code.toLowerCase(), { debug: 0 });
        let opened = false;
        const timer = setTimeout(() => {
          if (opened) return;
          try { peer.destroy(); } catch { /* ignore */ }
          if (--attempts > 0) start();
          else reject(new Error('创建房间超时，请检查网络'));
        }, 12000);

        peer.on('open', () => {
          if (opened) return;
          opened = true;
          clearTimeout(timer);
          this.peer = peer;
          this.host = true;
          this.room = new GameRoom(code);
          this.tickTimer = setInterval(() => {
            if (!this.closed && this.room) this.room.tick(Date.now());
          }, 50);
          peer.on('connection', (conn) => this.accept(conn));
          this.connected = true;
          resolve();
        });

        peer.on('error', (err) => {
          if (opened) return;
          clearTimeout(timer);
          try { peer.destroy(); } catch { /* ignore */ }
          if (err && err.type === 'unavailable-id' && attempts-- > 0) start();
          else reject(new Error('创建房间失败：' + (err?.type || '未知错误')));
        });
      };
      start();
    });
  }

  accept(conn) {
    if (this.conn) {
      try { conn.close(); } catch { /* ignore */ }
      return;
    }
    this.conn = conn;
    conn.on('data', (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (!this.remoteId) {
        if (msg.t !== 'join') return;
        const remote = {
          id: GUEST_ID,
          name: msg.name || '玩家',
          skin: msg.skin,
          send: (obj) => {
            if (this.conn && this.conn.open) this.conn.send(obj);
          },
        };
        const ok = this.room.addPlayer(remote);
        if (ok) this.remoteId = GUEST_ID;
        else {
          try { conn.close(); } catch { /* ignore */ }
          this.conn = null;
        }
        return;
      }
      this.room.handle(this.remoteId, msg);
    });
    conn.on('close', () => {
      if (this.conn !== conn) return;
      if (this.remoteId && this.room) this.room.removePlayer(this.remoteId);
      this.remoteId = null;
      this.conn = null;
    });
    conn.on('error', () => { /* ignore */ });
  }

  joinRoom(code) {
    return new Promise((resolve, reject) => {
      if (typeof window.Peer !== 'function') {
        reject(new Error('PeerJS 未加载'));
        return;
      }
      const peer = new window.Peer(undefined, { debug: 0 });
      this.peer = peer;
      let done = false;
      const fail = (message) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { peer.destroy(); } catch { /* ignore */ }
        reject(new Error(message));
      };
      const timer = setTimeout(() => fail('连接超时，请检查房间码与网络'), 15000);

      peer.on('error', (err) => {
        if (done) return;
        if (err?.type === 'peer-unavailable') fail('房间不存在或房主不在线');
        else fail('P2P 连接失败：' + (err?.type || '未知错误'));
      });

      peer.on('open', () => {
        const conn = peer.connect(PEER_PREFIX + code.toLowerCase(), { reliable: true });
        this.conn = conn;
        conn.on('open', () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          this.connected = true;
          this.bindConn(conn);
          resolve();
        });
        conn.on('error', () => { /* ignore */ });
      });
    });
  }

  bindConn(conn) {
    conn.on('data', (msg) => {
      if (!msg) return;
      if (msg.t === 'welcome') this.id = msg.you;
      this.emit(msg.t, msg);
    });
    conn.on('close', () => {
      if (this.closed) return;
      this.connected = false;
      this.emit('disconnect');
    });
  }

  send(obj) {
    if (!obj) return;
    if (this.host) {
      if (!this.room) return;
      if (obj.t === 'join') {
        if (this.localPlayer) return;
        const local = {
          id: HOST_ID,
          name: obj.name || '玩家',
          skin: obj.skin,
          send: (msg) => {
            if (msg.t === 'welcome') this.id = msg.you;
            this.emit(msg.t, msg);
          },
        };
        this.localPlayer = local;
        this.room.addPlayer(local);
        return;
      }
      this.room.handle(HOST_ID, obj);
      return;
    }
    if (this.conn && this.conn.open) this.conn.send(obj);
  }

  close() {
    this.closed = true;
    this.connected = false;
    clearInterval(this.tickTimer);
    try { this.conn?.close(); } catch { /* ignore */ }
    try { this.peer?.destroy(); } catch { /* ignore */ }
    this.conn = null;
    this.peer = null;
    this.room = null;
    this.localPlayer = null;
    this.remoteId = null;
  }
}
