'use strict';

/**
 * 谁是卧底 · 联机版服务端
 * ------------------------------------------------------------------
 * 零框架，仅依赖 ws。房间状态全部保存在内存，进程重启即清空。
 *
 * 安全约定（非常重要）：
 *   buildState() 按「观看者」裁剪状态——
 *     · 只把 viewer 自己的 role / word 发给他
 *     · 已出局玩家的身份对所有人生效（唱票后公开）
 *     · 投票阶段只暴露「谁投了」，绝不暴露「投给了谁」
 *   任何新增字段都要重新过一遍这条约定。
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const WORDS = require('./data/words.json');
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, 'public');

const CODE_LEN = 5;
const MAX_PLAYERS = 12;
const MIN_PLAYERS = 3;

const rooms = new Map(); // code -> room
const sockets = new Map(); // ws -> { playerId, code }

/* ============================ helpers ============================ */

const uid = () => crypto.randomBytes(8).toString('hex');

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function newCode() {
  let s = '';
  for (let i = 0; i < CODE_LEN; i++) s += String(Math.floor(Math.random() * 10));
  return rooms.has(s) ? newCode() : s;
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
}

function alivePlayers(r) {
  return r.players.filter(p => p.alive);
}

function nameOf(r, id) {
  const p = r.players.find(x => x.id === id);
  return p ? p.name : '?';
}

function roleLabel(role) {
  return role === 'spy' ? '卧底' : role === 'blank' ? '白板' : '平民';
}

function pickPair(r) {
  let i;
  do {
    i = Math.floor(Math.random() * WORDS.length);
  } while (r.usedPairs.includes(i) && r.usedPairs.length < WORDS.length);
  r.usedPairs.push(i);
  // 只记住最近一半，避免长时间游玩后候选池被耗尽
  if (r.usedPairs.length > Math.floor(WORDS.length / 2)) {
    r.usedPairs = r.usedPairs.slice(-Math.floor(WORDS.length / 2));
  }
  return WORDS[i];
}

function addLog(r, html) {
  r.logSeq += 1;
  r.logs.unshift({ n: r.logSeq, html: html });
  if (r.logs.length > 60) r.logs.pop();
}

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function bind(ws, playerId, code) {
  sockets.set(ws, { playerId, code });
}

/* ============================ 状态裁剪 ============================ */

/**
 * 按观看者生成脱敏状态。这是整个服务端唯一的状态出口。
 */
function buildState(r, viewerId) {
  const me = r.players.find(p => p.id === viewerId) || null;
  // 自己 / 已出局者 / 游戏结束后全员身份公开
  const revealAll = r.phase === 'ended';
  const canSee = p => revealAll || p.id === viewerId || !p.alive;

  return {
    type: 'state',
    code: r.code,
    phase: r.phase,
    round: r.round,
    settings: r.settings,
    wordCount: WORDS.length,

    me: me ? {
      id: me.id,
      name: me.name,
      isHost: me.id === r.hostId,
      role: me.role,
      word: me.word,
      alive: me.alive,
      ready: me.ready
    } : null,

    players: r.players.map(p => ({
      id: p.id,
      name: p.name,
      isHost: p.id === r.hostId,
      alive: p.alive,
      ready: p.ready,
      role: canSee(p) ? p.role : null,
      word: canSee(p) ? p.word : null
    })),

    order: r.order,
    turn: r.turn,
    // 只暴露投票这件事本身，不暴露投票对象
    voteCast: r.phase === 'voting' ? Object.keys(r.votes) : [],
    tie: r.tiePool.slice(),
    tally: (r.phase === 'reveal' || r.phase === 'ended') ? r.tally : null,
    winner: r.winner,
    logs: r.logs
  };
}

function broadcast(r) {
  for (const [ws, meta] of sockets) {
    if (meta.code === r.code) send(ws, buildState(r, meta.playerId));
  }
}

/* ============================ 房间操作 ============================ */

function createRoom(ws, msg, playerId) {
  const name = String(msg.name || '').trim().slice(0, 12) || '房主';
  const total = Math.min(MAX_PLAYERS, Math.max(MIN_PLAYERS, Number(msg.total) || 8));
  const spyCount = Math.min(
    Math.max(1, Math.floor(total / 4)),
    Math.max(1, Number(msg.spyCount) || 1)
  );

  const r = {
    code: newCode(),
    hostId: playerId,
    settings: { total, spyCount, withBlank: !!msg.withBlank },
    players: [{ id: playerId, name, role: null, word: null, alive: true, ready: false }],
    phase: 'waiting',
    round: 0,
    order: [],
    turn: 0,
    votes: {},
    tiePool: [],
    tally: null,
    winner: null,
    logs: [],
    logSeq: 0,
    usedPairs: []
  };

  rooms.set(r.code, r);
  addLog(r, `<b>${esc(name)}</b> 创建了房间`);
  bind(ws, playerId, r.code);
  broadcast(r);
}

function joinRoom(ws, msg, playerId) {
  const r = rooms.get(String(msg.code || '').trim());
  if (!r) return send(ws, { type: 'error', message: '找不到这个房间，请检查房间码' });
  if (r.phase !== 'waiting') return send(ws, { type: 'error', message: '这局已经开始，请等待下一局' });
  if (r.players.length >= r.settings.total) return send(ws, { type: 'error', message: '房间满了' });

  const name = String(msg.name || '').trim().slice(0, 12) || ('玩家' + (r.players.length + 1));
  r.players.push({ id: playerId, name, role: null, word: null, alive: true, ready: false });
  addLog(r, `<b>${esc(name)}</b> 加入了房间`);
  bind(ws, playerId, r.code);
  broadcast(r);
}

function reattach(ws, msg, playerId) {
  const r = rooms.get(String(msg.code || '').trim());
  if (!r) return send(ws, { type: 'error', message: '房间已失效，请返回大厅' });
  const p = r.players.find(x => x.id === playerId);
  if (!p) return send(ws, { type: 'error', message: '房间已失效，请返回大厅' });
  bind(ws, playerId, r.code);
  send(ws, buildState(r, playerId));
}

/** 发牌 / 重开一局：重新分配身份，词对不重复 */
function deal(r) {
  const n = r.players.length;
  const pair = pickPair(r);
  const roles = [];
  for (let i = 0; i < r.settings.spyCount; i++) roles.push('spy');
  if (r.settings.withBlank && n - r.settings.spyCount > 1) roles.push('blank');
  while (roles.length < n) roles.push('civ');
  shuffle(roles);

  r.players.forEach((p, i) => {
    p.role = roles[i];
    p.word = roles[i] === 'spy' ? pair[1] : (roles[i] === 'blank' ? '' : pair[0]);
    p.alive = true;
    p.ready = false;
  });

  r.phase = 'dealing';
  r.round = 0;
  r.order = [];
  r.turn = 0;
  r.votes = {};
  r.tiePool = [];
  r.tally = null;
  r.winner = null;
  addLog(r, '发牌完成，请各自查看词语，看完后点击「我记住了」');
  broadcast(r);
}

function startGame(r) {
  if (r.players.length < MIN_PLAYERS) return;
  deal(r);
}

function markReady(r, playerId) {
  if (r.phase !== 'dealing') return;
  const p = r.players.find(x => x.id === playerId);
  if (!p || p.ready) return;
  p.ready = true;
  addLog(r, `<b>${esc(p.name)}</b> 已确认看牌`);
  broadcast(r);
}

function beginDescribe(r) {
  if (r.players.filter(p => !p.ready).length) return;
  r.round += 1;
  const ids = alivePlayers(r).map(p => p.id);
  const start = Math.floor(Math.random() * ids.length);
  r.order = ids.slice(start).concat(ids.slice(0, start));
  r.turn = 0;
  r.phase = 'describing';
  addLog(r, `第 <b>${r.round}</b> 轮描述开始`);
  broadcast(r);
}

function nextTurn(r) {
  if (r.phase !== 'describing') return;
  if (r.turn < r.order.length - 1) r.turn += 1;
  else r.turn = r.order.length; // 全部发言完毕
  broadcast(r);
}

function toVote(r) {
  if (r.phase !== 'describing') return;
  r.phase = 'voting';
  r.votes = {};
  r.tiePool = [];
  r.tally = null;
  addLog(r, '进入投票环节，结果在全员投完后公开');
  broadcast(r);
}

function castVote(r, voterId, targetId) {
  if (r.phase !== 'voting') return;
  const voter = r.players.find(p => p.id === voterId);
  if (!voter || !voter.alive) return;
  const pool = r.tiePool.length ? r.tiePool : alivePlayers(r).map(p => p.id);
  if (!pool.includes(targetId) || targetId === voterId) return;

  const first = !r.votes[voterId];
  r.votes[voterId] = targetId;
  if (first) addLog(r, `<b>${esc(voter.name)}</b> 已投票`);
  broadcast(r);

  if (Object.keys(r.votes).length === alivePlayers(r).length) tally(r);
}

function tally(r) {
  const pool = r.tiePool.length ? r.tiePool : alivePlayers(r).map(p => p.id);
  const counts = {};
  pool.forEach(id => { counts[id] = 0; });
  Object.values(r.votes).forEach(t => { if (counts[t] !== undefined) counts[t] += 1; });

  let max = 0;
  let top = [];
  pool.forEach(id => {
    const c = counts[id] || 0;
    if (c > max) { max = c; top = [id]; }
    else if (c === max) top.push(id);
  });

  r.votes = {};

  if (top.length > 1) {
    r.tiePool = top.slice();
    addLog(r, `<b>平票</b> — ${top.map(id => esc(nameOf(r, id))).join('、')} 需要重新投票`);
    broadcast(r);
    return;
  }

  const out = r.players.find(p => p.id === top[0]);
  out.alive = false;
  r.tiePool = [];
  r.tally = { counts, top, max, outId: out.id };
  r.phase = 'reveal';
  addLog(r, `<b>${esc(out.name)}</b> 以 <b>${max}</b> 票出局，身份是 <b>${roleLabel(out.role)}</b>`);
  r.winner = checkWin(r);
  broadcast(r);
}

function checkWin(r) {
  const a = alivePlayers(r);
  const spies = a.filter(p => p.role === 'spy');
  if (spies.length === 0) return 'civ';
  if (a.length <= 2) return 'spy';
  return null;
}

function nextRound(r) {
  if (r.winner) {
    r.phase = 'ended';
    addLog(r, r.winner === 'civ'
      ? '<b>平民阵营获胜</b>，所有身份已揭晓'
      : '<b>卧底阵营获胜</b>，所有身份已揭晓');
    broadcast(r);
    return;
  }
  beginDescribe(r);
}

function leaveRoom(r, playerId) {
  const p = r.players.find(x => x.id === playerId);
  if (!p) return;

  if (r.phase === 'waiting') {
    r.players = r.players.filter(x => x.id !== playerId);
    addLog(r, `<b>${esc(p.name)}</b> 离开了房间`);
    if (r.players.length === 0) {
      rooms.delete(r.code);
      return;
    }
    if (r.hostId === playerId) r.hostId = r.players[0].id;
    broadcast(r);
  } else {
    // 游戏进行中仅标记离线，保留座位；可选观察位
    addLog(r, `<b>${esc(p.name)}</b> 断线，可刷新页面重连`);
    broadcast(r);
  }
}

/* ============================ 消息路由 ============================ */

function handle(ws, raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch { return; }
  if (!msg || typeof msg.type !== 'string') return;

  const meta = sockets.get(ws);
  // 新连接尚未绑定时，客户端用 playerId 表明身份
  const playerId = meta ? meta.playerId : (typeof msg.playerId === 'string' ? msg.playerId : uid());

  switch (msg.type) {
    case 'hello':
      send(ws, { type: 'ready', playerId });
      if (msg.code) reattach(ws, msg, playerId);
      break;

    case 'create':
      createRoom(ws, msg, playerId);
      break;

    case 'join':
      joinRoom(ws, msg, playerId);
      break;

    case 'rejoin':
      reattach(ws, msg, playerId);
      break;

    /* 以下操作都需要已绑定房间 */
    case 'ready':
    case 'start':
    case 'begin':
    case 'nextTurn':
    case 'toVote':
    case 'vote':
    case 'nextRound':
    case 'restart':
    case 'leave': {
      if (!meta) return;
      const r = rooms.get(meta.code);
      if (!r) return send(ws, { type: 'error', message: '房间已失效' });
      const isHost = r.hostId === playerId;

      switch (msg.type) {
        case 'ready': markReady(r, playerId); break;
        case 'start': if (isHost) startGame(r); break;
        case 'begin': if (isHost) beginDescribe(r); break;
        case 'nextTurn': if (isHost) nextTurn(r); break;
        case 'toVote': if (isHost) toVote(r); break;
        case 'vote': castVote(r, playerId, msg.targetId); break;
        case 'nextRound': if (isHost) nextRound(r); break;
        case 'restart': if (isHost) deal(r); break;
        case 'leave': leaveRoom(r, playerId); sockets.delete(ws); break;
      }
      break;
    }

    default:
      break;
  }
}

/* ============================ HTTP 静态服务 ============================ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.woff2': 'font/woff2'
};

const server = http.createServer((req, res) => {
  let pathname;
  try { pathname = new URL(req.url, 'http://localhost').pathname; }
  catch { res.writeHead(400); return res.end('bad request'); }
  if (pathname === '/') pathname = '/index.html';

  const file = path.join(PUBLIC_DIR, pathname);
  if (!file.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('forbidden');
  }

  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 not found');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server });

function onDisconnect(ws) {
  const meta = sockets.get(ws);
  if (!meta) return;
  sockets.delete(ws);

  // 看牌阶段掉线：视为已确认，避免房主永远等不齐人
  const r = rooms.get(meta.code);
  if (r && r.phase === 'dealing') {
    const p = r.players.find(x => x.id === meta.playerId);
    if (p && !p.ready) {
      p.ready = true;
      addLog(r, `<b>${esc(p.name)}</b> 掉线，已自动确认看牌`);
      broadcast(r);
    }
  }
}

wss.on('connection', ws => {
  ws.on('message', raw => handle(ws, raw.toString()));
  ws.on('close', () => onDisconnect(ws));
  ws.on('error', () => onDisconnect(ws));
});

server.listen(PORT, () => {
  console.log(`谁是卧底 · 联机版已启动`);
  console.log(`本机打开: http://localhost:${PORT}`);
  console.log(`词库对数: ${WORDS.length}`);
});
