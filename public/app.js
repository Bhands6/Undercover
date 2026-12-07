'use strict';

/* ==================================================================
 * 谁是卧底 · 联机版前端
 * 服务端按观看者裁剪状态：只有自己的词对自己可见，投票对象保密。
 * ================================================================== */

/* ------------------------------ 工具 ------------------------------ */
function $(id) { return document.getElementById(id); }
function pad(n) { return (n < 10 ? '0' : '') + n; }
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
}
function makeId() {
  try { return crypto.randomUUID(); }
  catch { return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2); }
}

/* ------------------------------ 状态 ------------------------------ */
let playerId = localStorage.getItem('uc_pid') || makeId();
localStorage.setItem('uc_pid', playerId);
let roomCode = localStorage.getItem('uc_code') || '';
let savedName = localStorage.getItem('uc_name') || '';

// 大厅本地配置
let cfg = { total: 8, spyCount: 1, withBlank: true };
// 本地 UI 状态
let state = null;
let lastPhase = null;
let flipped = false;
let selectedVote = null;
let ws = null;
let reconnectTimer = null;
let toastTimer = null;

/* ------------------------------ 连接 ------------------------------ */
function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(proto + '://' + location.host);
  ws.onopen = function () {
    send({ type: 'hello', playerId: playerId, code: roomCode || undefined });
  };
  ws.onmessage = function (e) {
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    if (m.type === 'state') {
      state = m;
      if (m.code) {
        roomCode = m.code;
        localStorage.setItem('uc_code', m.code);
      }
      render();
    } else if (m.type === 'error') {
      toast(m.message);
      if (/房间已失效|找不到这个房间/.test(m.message)) {
        roomCode = '';
        localStorage.removeItem('uc_code');
        state = null;
        render();
      }
    } else if (m.type === 'ready') {
      playerId = m.playerId;
      localStorage.setItem('uc_pid', playerId);
    }
  };
  ws.onclose = function () {
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connect, 1500);
  };
  ws.onerror = function () { /* onclose 会接管重连 */ };
}

function send(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2800);
}

/* ------------------------------ 视图切换 ------------------------------ */
function viewForPhase(phase) {
  if (!state || !state.code) return 'view-lobby';
  if (phase === 'waiting') return 'view-room';
  if (phase === 'dealing') return 'view-deal';
  if (phase === 'describing') return 'view-describe';
  if (phase === 'voting' || phase === 'reveal') return 'view-vote';
  if (phase === 'ended') return 'view-end';
  return 'view-lobby';
}

function showView(id) {
  Array.prototype.forEach.call(document.querySelectorAll('.panel'), function (p) {
    p.classList.toggle('is-active', p.id === id);
  });
}

function setPhase(step, titleHtml, sub, pill) {
  const order = ['lobby', 'deal', 'describe', 'vote', 'end'];
  const cur = order.indexOf(step);
  Array.prototype.forEach.call(document.querySelectorAll('#ledger .step'), function (el) {
    const i = order.indexOf(el.getAttribute('data-step'));
    el.classList.remove('is-now', 'is-past');
    if (i < cur) el.classList.add('is-past');
    if (i === cur) el.classList.add('is-now');
  });
  $('stageTitle').innerHTML = titleHtml;
  $('stageSub').textContent = sub;
  $('roundPill').textContent = pill;
}

/* ------------------------------ 主渲染 ------------------------------ */
function render() {
  const s = state;
  const phase = s ? s.phase : null;
  const view = viewForPhase(phase);

  // 阶段切换时清理本地 UI 状态（同一阶段内别人操作不会重置）
  if (lastPhase !== phase) {
    flipped = false;
    selectedVote = null;
    $('card3d').classList.remove('flipped');
    lastPhase = phase;
  }

  showView(view);
  renderRail(s);
  renderHeader(view, s);

  if (view === 'view-lobby') renderLobby();
  else if (view === 'view-room') renderRoom(s);
  else if (view === 'view-deal') renderDeal(s);
  else if (view === 'view-describe') renderDescribe(s);
  else if (view === 'view-vote') renderVote(s);
  else if (view === 'view-end') renderEnd(s);
}

function renderRail(s) {
  const alive = s ? s.players.filter(p => p.alive).length : 0;
  const out = s ? s.players.filter(p => !p.alive).length : 0;
  $('tRound').innerHTML = (s ? s.round : 0) + '<small>轮</small>';
  $('tAlive').innerHTML = alive + '<small>人</small>';
  $('tOut').innerHTML = out + '<small>人</small>';
  $('wordCount').textContent = s ? s.wordCount : '—';

  const logs = s ? s.logs : [];
  $('log').innerHTML = logs.map(function (l, i) {
    return '<div class="log-item" style="animation-delay:' + (i * 0.03) + 's">' +
      '<div class="idx">' + pad(l.n) + '</div><div>' + l.html + '</div></div>';
  }).join('');
}

function renderHeader(view, s) {
  const round = s ? 'Round ' + pad(s.round) : 'Round 00';
  switch (view) {
    case 'view-lobby':
      setPhase('lobby', '入局<em>准备</em>', 'Create a room or join one', round + ' · Lobby'); break;
    case 'view-room':
      setPhase('lobby', '房间<em>等待</em>', 'Waiting for players to join', round + ' · Waiting'); break;
    case 'view-deal':
      setPhase('deal', '秘密<em>发牌</em>', 'Each player receives one secret card', round + ' · Dealing'); break;
    case 'view-describe':
      setPhase('describe', '轮流<em>描述</em>', 'Describe your word without revealing it', round + ' · Speaking'); break;
    case 'view-vote':
      if (s && s.phase === 'reveal')
        setPhase('vote', '唱票<em>结果</em>', 'The votes are in', round + ' · Revealing');
      else
        setPhase('vote', '投票<em>放逐</em>', 'Who is the undercover?', round + ' · Voting');
      break;
    case 'view-end':
      setPhase('end', '胜负<em>揭晓</em>', 'All roles revealed', round + ' · Finished'); break;
  }
}

/* ------------------------------ 大厅 ------------------------------ */
function refreshCfg() {
  const maxSpy = Math.max(1, Math.floor(cfg.total / 4));
  cfg.spyCount = Math.min(cfg.spyCount, maxSpy);
  const blank = cfg.withBlank ? 1 : 0;
  const civ = cfg.total - cfg.spyCount - blank;

  $('totalVal').innerHTML = cfg.total + '<small>人</small>';
  $('spyVal').innerHTML = cfg.spyCount + '<small>人</small>';
  $('sumTotal').textContent = cfg.total;
  $('sumSpy').textContent = cfg.spyCount;
  $('sumCiv').textContent = Math.max(0, civ);
  $('sumBlank').textContent = blank;
  $('totalMinus').disabled = cfg.total <= 3;
  $('totalPlus').disabled = cfg.total >= 12;
  $('spyMinus').disabled = cfg.spyCount <= 1;
  $('spyPlus').disabled = cfg.spyCount >= maxSpy;
}

function renderLobby() {
  if (!savedName) savedName = '玩家' + Math.floor(Math.random() * 90 + 10);
  $('myName').value = savedName;
  const urlCode = new URLSearchParams(location.search).get('room');
  if (urlCode && !$('joinCode').value) $('joinCode').value = urlCode.replace(/\D/g, '').slice(0, 5);
  refreshCfg();
}

/* ------------------------------ 房间等待 ------------------------------ */
function renderRoom(s) {
  $('roomCode').textContent = s.code;
  $('rTotal').textContent = s.players.length;
  $('rNeed').textContent = s.settings.total;
  $('rSpy').textContent = s.settings.spyCount;
  $('rBlank').textContent = s.settings.withBlank ? 1 : 0;

  $('roomSeats').innerHTML = s.players.map(function (p, i) {
    const cls = 'seat' + (p.id === s.me.id ? ' me' : '');
    return '<div class="' + cls + '">' +
      '<div class="host">' + (p.isHost ? 'HOST' : '') + '</div>' +
      '<div class="no">Seat ' + pad(i + 1) + '</div>' +
      '<div class="nm">' + esc(p.name) + '</div>' +
      '<div class="st">' + (p.id === s.me.id ? 'You' : 'Ready') + '</div>' +
      '</div>';
  }).join('');

  const isHost = s.me && s.me.isHost;
  const enough = s.players.length >= 3;
  $('btnStart').style.display = isHost ? '' : 'none';
  $('btnStart').disabled = !enough;
  $('btnStart').innerHTML = '<span>' +
    (enough ? '人齐了 · 开始发牌' : '至少 3 人才能开始') + '</span>';
  $('waitingHint').style.display = isHost ? 'none' : '';
}

/* ------------------------------ 看牌 ------------------------------ */
function renderDeal(s) {
  const me = s.me;
  if (!me) return;

  $('dealBadge').textContent = 'Your card';
  $('dealName').textContent = me.name;

  const isBlank = me.role === 'blank';
  $('cardWord').textContent = isBlank ? '白板' : (me.word || '');
  $('cardWord').className = 'cn' + (isBlank ? ' blank' : '');
  $('cardWordEn').textContent = isBlank ? 'you have no word' : 'keep it secret';

  const tag = $('cardRoleTag');
  if (me.role === 'spy') { tag.textContent = 'Undercover'; tag.className = 'tag red'; }
  else if (isBlank) { tag.textContent = 'Blank'; tag.className = 'tag'; }
  else { tag.textContent = 'Civilian'; tag.className = 'tag'; }

  $('cardNo').textContent = isBlank ? 'No word' : 'Round 01';
  $('cardSeal').className = 'seal small' + (me.role === 'spy' ? '' : (isBlank ? ' gold' : ''));
  $('cardSeal').textContent = me.role === 'spy' ? '卧' : (isBlank ? '白' : '民');

  $('btnRevealCard').disabled = flipped || me.ready;
  $('btnReady').disabled = !flipped || me.ready;
  $('btnReady').innerHTML = '<span>' + (me.ready ? '已确认' : '我记住了') + '</span>';
  $('dealQ').textContent = me.ready
    ? '已确认，等待其他人看完'
    : (flipped ? '记住你的词，别让别人看见' : '确认四周无人偷看，点击卡牌查看词语');
  $('dealQ2').textContent = me.ready ? 'Waiting for others' : 'Tap the card to reveal your word';

  $('deckStrip').innerHTML = s.players.map(function (p, i) {
    const cls = 'chip' + (p.ready ? ' done' : '') + (p.id === s.me.id ? ' active' : '');
    return '<div class="' + cls + '"><div class="n">' + (p.ready ? '✓' : pad(i + 1)) +
      '</div><div class="t">' + esc(p.name) + '</div></div>';
  }).join('');

  const isHost = me.isHost;
  const allReady = s.players.every(p => p.ready);
  $('dealHostHint').style.display = isHost ? '' : 'none';
  $('dealHostRow').style.display = isHost ? '' : 'none';
  $('btnBeginDescribe').disabled = !allReady;
}

/* ------------------------------ 描述 ------------------------------ */
function renderDescribe(s) {
  const speakerId = s.order[s.turn];
  const speaker = s.players.find(p => p.id === speakerId);
  const isHost = s.me && s.me.isHost;

  if (speaker) {
    $('turnBadge').textContent = 'Turn ' + pad(s.turn + 1);
    $('turnName').textContent = speaker.name + (speaker.id === s.me.id ? '（你）' : '');
  } else {
    $('turnBadge').textContent = 'Turn done';
    $('turnName').textContent = '全部描述完毕';
  }

  $('seatTrack').innerHTML = s.players.map(function (p, i) {
    const pos = s.order.indexOf(p.id);
    const spoken = pos > -1 && pos < s.turn;
    const now = p.id === speakerId && p.alive;
    const cls = 'seat' + (now ? ' now' : '') + (spoken ? ' spoken' : '') +
      (!p.alive ? ' dead' : '') + (p.id === s.me.id ? ' me' : '');
    const st = !p.alive ? 'Eliminated' : (now ? 'Now speaking' : (spoken ? 'Done' : 'Waiting'));
    return '<div class="' + cls + '">' +
      '<div class="host">' + (p.isHost ? 'HOST' : '') + '</div>' +
      '<div class="no">Seat ' + pad(i + 1) + '</div>' +
      '<div class="nm">' + esc(p.name) + '</div>' +
      '<div class="st">' + st + '</div></div>';
  }).join('');

  $('orderList').innerHTML = s.order.map(function (id, k) {
    const p = s.players.find(x => x.id === id);
    const cls = 'order-num' + (k < s.turn ? ' done' : '') + (k === s.turn ? ' active' : '');
    return '<div class="' + cls + '"><div class="b">' + pad(k + 1) + '</div>' +
      '<div class="nm">' + esc(p ? p.name : '?') + '</div></div>';
  }).join('');

  $('btnNextTurn').style.display = isHost ? '' : 'none';
  $('btnToVote').style.display = isHost ? '' : 'none';
  $('describeWait').style.display = isHost ? 'none' : '';
  $('btnNextTurn').disabled = s.turn >= s.order.length - 1;
}

/* ------------------------------ 投票 ------------------------------ */
function renderVote(s) {
  const isHost = s.me && s.me.isHost;
  const tallying = s.phase === 'reveal';
  const hasVoted = s.voteCast.indexOf(s.me.id) > -1;
  const tie = s.tie.length > 0;
  const pool = tie ? s.tie : s.players.filter(p => p.alive).map(p => p.id);

  if (tallying) {
    $('voteDesc').textContent = '本轮唱票结果已公布，出局玩家的身份已经公开。';
  } else if (tie) {
    $('voteDesc').innerHTML = '<b style="color:var(--red);letter-spacing:.14em">平票！</b> ' +
      tie.map(id => esc(nameOf(s, id))).join(' / ') + ' 票数相同，请在他们之间重新投票。';
  } else {
    $('voteDesc').textContent = '你怀疑谁是卧底？选择一名玩家并确认。所有人的选择投完后才会公开唱票。';
  }

  $('voteGrid').innerHTML = s.players.map(function (p, i) {
    const can = pool.indexOf(p.id) > -1 && p.alive;
    const mine = p.id === s.me.id;
    const cls = 'vote-card' + (!can ? ' dead' : '') + (mine ? ' mine' : '') +
      (selectedVote === p.id ? ' sel' : '');
    let cnt = '';
    if (tallying && s.tally && s.tally.counts[p.id]) {
      cnt = '<div class="count">' + s.tally.counts[p.id] + '<small>票</small></div>';
    }
    return '<div class="' + cls + '" data-id="' + p.id + '">' +
      '<div class="idx">' + pad(i + 1) + '</div>' +
      '<div><div class="nm">' + esc(p.name) + '</div>' +
      '<div class="meta">' + (mine ? 'Yourself' : (can ? 'Alive' : 'Out')) + '</div></div>' +
      cnt + '</div>';
  }).join('');

  Array.prototype.forEach.call($('voteGrid').querySelectorAll('.vote-card'), function (card) {
    card.addEventListener('click', function () {
      if (tallying || hasVoted) return;
      const id = card.getAttribute('data-id');
      if (id === s.me.id || pool.indexOf(id) === -1) return;
      selectedVote = id;
      renderVote(s);
    });
  });

  $('btnVote').style.display = tallying || hasVoted ? 'none' : '';
  $('btnClearVote').style.display = tallying || hasVoted ? 'none' : '';
  $('btnVote').disabled = selectedVote === null;
  $('voteWait').style.display = (!tallying && hasVoted)
    ? '' : 'none';

  if (tallying) {
    $('resultZone').innerHTML = buildTally(s, isHost);
    const advance = $('btnAdvance');
    if (advance) {
      advance.addEventListener('click', function () { send({ type: 'nextRound' }); });
    }
  } else {
    $('resultZone').innerHTML = '';
  }
}

function nameOf(s, id) {
  const p = s.players.find(x => x.id === id);
  return p ? p.name : '?';
}

function buildTally(s, isHost) {
  const t = s.tally;
  const out = s.players.find(p => p.id === t.outId);
  const roleCls = out.role === 'spy' ? 'red' : (out.role === 'blank' ? 'blank' : 'civ');
  const roleText = out.role === 'spy' ? 'Undercover · 卧底'
    : (out.role === 'blank' ? 'Blank · 白板' : 'Civilian · 平民');
  const sealText = out.role === 'spy' ? '卧' : (out.role === 'blank' ? '白' : '民');

  const counts = s.players.filter(p => t.counts[p.id] > 0).map(function (p) {
    return '<div class="vote-count">' + esc(p.name) + ' <b>' + t.counts[p.id] + '</b></div>';
  }).join('');

  return '<div class="result-banner">' +
    '<div class="who"><div class="seal' + (out.role === 'spy' ? '' : ' gold') + '">' + sealText + '</div>' +
    '<div><div class="nm">' + esc(out.name) + '</div>' +
    '<div class="rl ' + roleCls + '">' + roleText + '</div></div></div>' +
    '<div class="word"><small>His / Her word</small>' +
    (out.role === 'blank' ? '（白板 · 无词）' : esc(out.word)) + '</div>' +
    '</div>' +
    '<div class="vote-counts">' + counts + '</div>' +
    '<div class="btn-row">' +
    (isHost
      ? '<button class="btn primary lg" id="btnAdvance"><span>' +
        (s.winner ? '揭晓最终结果' : '进入下一轮') + '</span></button>'
      : '<div class="waiting-hint">等待房主继续…</div>') +
    '</div>';
}

/* ------------------------------ 结束 ------------------------------ */
function renderEnd(s) {
  const civWin = s.winner === 'civ';
  $('endKicker').textContent = civWin ? 'Civilians win' : 'Undercover wins';
  $('endTitle').textContent = civWin ? '卧底落网' : '卧底潜伏';
  $('endTitle').className = civWin ? '' : 'red';
  $('endLead').textContent = civWin
    ? '所有卧底都已被识破放逐，平民阵营赢得本局。桌上每一张牌，现在都可以翻过来了。'
    : '卧底成功撑到最后，平民阵营未能识破伪装。这局的关键词，将成为下一个故事的开头。';

  $('revealGrid').innerHTML = s.players.map(function (p, i) {
    const cls = 'reveal-card' + (p.role === 'spy' ? ' red' : (p.role === 'blank' ? ' gold' : ''));
    const rl = p.role === 'spy' ? 'Undercover · 卧底'
      : (p.role === 'blank' ? 'Blank · 白板' : 'Civilian · 平民');
    const sealText = p.role === 'spy' ? '卧' : (p.role === 'blank' ? '白' : '民');
    return '<div class="' + cls + '" style="animation-delay:' + (i * 0.07) + 's">' +
      (p.role === 'spy' ? '<div class="rip"></div>' : '') +
      '<div class="top"><div class="nm">' + esc(p.name) + '</div>' +
      '<div class="seal small' + (p.role === 'spy' ? '' : ' gold') + '">' + sealText + '</div></div>' +
      '<div class="wd">' + (p.role === 'blank' ? '（无词）' : esc(p.word)) + '</div>' +
      '<div class="rl">' + rl + '</div></div>';
  }).join('');

  if (!civWin && !window.__confettiDone) {
    window.__confettiDone = true;
    confetti();
  }
}

function confetti() {
  const colors = ['#D4402E', '#C9A227', '#EDE5D6', '#A32B1E', '#8B7F6D'];
  for (let i = 0; i < 48; i++) {
    (function (i) {
      const el = document.createElement('div');
      el.className = 'confetti';
      el.style.left = (Math.random() * 100) + 'vw';
      el.style.background = colors[i % colors.length];
      el.style.opacity = String(0.5 + Math.random() * 0.5);
      document.body.appendChild(el);
      const dur = 2600 + Math.random() * 2600;
      el.animate([
        { transform: 'translateY(0) rotate(0deg)', opacity: 1 },
        { transform: 'translateY(105vh) rotate(' + (Math.random() * 720 - 360) + 'deg)', opacity: 0 }
      ], { duration: dur, delay: Math.random() * 900, easing: 'cubic-bezier(.25,.6,.3,1)' });
      setTimeout(function () { el.remove(); }, dur + 1000);
    })(i);
  }
}

/* ------------------------------ 事件 ------------------------------ */
function nameValue() {
  const v = $('myName').value.trim();
  return v || ('玩家' + Math.floor(Math.random() * 90 + 10));
}

$('totalMinus').addEventListener('click', function () { if (cfg.total > 3) { cfg.total--; refreshCfg(); } });
$('totalPlus').addEventListener('click', function () { if (cfg.total < 12) { cfg.total++; refreshCfg(); } });
$('spyMinus').addEventListener('click', function () { if (cfg.spyCount > 1) { cfg.spyCount--; refreshCfg(); } });
$('spyPlus').addEventListener('click', function () {
  if (cfg.spyCount < Math.max(1, Math.floor(cfg.total / 4))) { cfg.spyCount++; refreshCfg(); }
});
$('blankSwitch').addEventListener('click', function (e) {
  e.preventDefault();
  cfg.withBlank = !cfg.withBlank;
  $('blankSwitch').classList.toggle('on', cfg.withBlank);
  refreshCfg();
});

$('btnCreate').addEventListener('click', function () {
  savedName = nameValue();
  localStorage.setItem('uc_name', savedName);
  send({ type: 'create', playerId: playerId, name: savedName,
    total: cfg.total, spyCount: cfg.spyCount, withBlank: cfg.withBlank });
});

$('btnJoin').addEventListener('click', function () {
  const code = $('joinCode').value.replace(/\D/g, '').slice(0, 5);
  if (code.length !== 5) { toast('请输入 5 位房间码'); return; }
  savedName = nameValue();
  localStorage.setItem('uc_name', savedName);
  send({ type: 'join', playerId: playerId, name: savedName, code: code });
});

$('joinCode').addEventListener('keydown', function (e) {
  if (e.key === 'Enter') $('btnJoin').click();
});

$('btnCopyLink').addEventListener('click', function () {
  const link = location.origin + location.pathname + '?room=' + roomCode;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(link)
      .then(function () { toast('邀请链接已复制'); })
      .catch(function () { toast('复制失败，请手动复制房间码'); });
  } else {
    toast('请手动复制房间码：' + roomCode);
  }
});

$('btnStart').addEventListener('click', function () { send({ type: 'start' }); });
$('btnLeaveRoom').addEventListener('click', function () {
  send({ type: 'leave' });
  roomCode = '';
  localStorage.removeItem('uc_code');
  state = null;
  render();
});

$('card3d').addEventListener('click', function () {
  if (flipped || !state || state.me.ready) return;
  flipped = true;
  $('card3d').classList.add('flipped');
  renderDeal(state);
});
$('btnRevealCard').addEventListener('click', function () { $('card3d').click(); });
$('btnReady').addEventListener('click', function () { send({ type: 'ready' }); });
$('btnBeginDescribe').addEventListener('click', function () { send({ type: 'begin' }); });

$('btnNextTurn').addEventListener('click', function () { send({ type: 'nextTurn' }); });
$('btnToVote').addEventListener('click', function () { send({ type: 'toVote' }); });

$('btnVote').addEventListener('click', function () {
  if (selectedVote === null) return;
  send({ type: 'vote', targetId: selectedVote });
  selectedVote = null;
});
$('btnClearVote').addEventListener('click', function () {
  selectedVote = null;
  if (state) renderVote(state);
});

$('btnAgain').addEventListener('click', function () {
  window.__confettiDone = false;
  send({ type: 'restart' });
});
$('btnBackLobby').addEventListener('click', function () {
  roomCode = '';
  localStorage.removeItem('uc_code');
  state = null;
  window.__confettiDone = false;
  render();
});

/* ------------------------------ 启动 ------------------------------ */
refreshCfg();
render();
connect();
