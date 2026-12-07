'use strict';

/**
 * 联机流程自动化验证（不依赖浏览器）
 * 启动服务后运行：node test/flow.js
 */
const WebSocket = require('ws');
const URL = 'ws://localhost:' + (process.env.PORT || 3000);

function makeClient(id) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL);
    const c = { id, ws, state: null, error: null };
    ws.on('open', () => {
      send(c, { type: 'hello', playerId: id });
      resolve(c);
    });
    ws.on('message', raw => {
      const m = JSON.parse(raw);
      if (m.type === 'state') c.state = m;
      if (m.type === 'error') c.error = m.message;
    });
    ws.on('error', reject);
  });
}
function send(c, obj) { c.ws.send(JSON.stringify(obj)); }
function wait(c, pred, label) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => {
      if (c.state && pred(c.state)) return resolve(c.state);
      if (c.error) return reject(new Error(c.id + ' → ' + c.error));
      if (Date.now() - t0 > 5000) return reject(new Error('超时等待：' + label + ' (' + c.id + ')'));
      setTimeout(tick, 15);
    };
    tick();
  });
}
function assert(cond, msg) {
  if (!cond) throw new Error('断言失败：' + msg);
}

(async () => {
  const host = await makeClient('host');
  const p2 = await makeClient('p2');
  const p3 = await makeClient('p3');
  const p4 = await makeClient('p4');
  const all = [host, p2, p3, p4];
  const byId = Object.fromEntries(all.map(c => [c.id, c]));

  // 1. 建房 + 加入
  send(host, { type: 'create', playerId: 'host', name: '房主', total: 4, spyCount: 1, withBlank: true });
  await wait(host, s => !!s.code, '建房');
  const code = host.state.code;
  console.log('✓ 房间创建:', code, '词库总数:', host.state.wordCount);

  for (const [c, name] of [[p2, '小美'], [p3, '大伟'], [p4, '婷婷']]) {
    send(c, { type: 'join', playerId: c.id, name, code });
  }
  await Promise.all(all.map(c => wait(c, s => s.players.length === 4, '全员入房')));
  console.log('✓ 4 人入房');

  // 2. 发牌 + 脱敏检查
  send(host, { type: 'start' });
  await Promise.all(all.map(c => wait(c, s => s.phase === 'dealing', '发牌')));
  for (const c of all) {
    const s = c.state;
    assert(s.me && s.me.role, c.id + ' 应有自己的身份');
    const others = s.players.filter(p => p.id !== c.id);
    assert(others.every(p => p.role === null && p.word === null), c.id + ' 不应看到别人的词/身份');
  }
  console.log('✓ 发牌完成，他人身份与词语均未泄露');

  // 3. 全员确认 + 开始描述
  for (const c of all) send(c, { type: 'ready' });
  await wait(host, s => s.players.every(p => p.ready), '全员确认');
  send(host, { type: 'begin' });
  await wait(host, s => s.phase === 'describing', '进入描述');
  assert(host.state.order.length === 4, '发言顺序应含 4 人');
  console.log('✓ 描述阶段，发言顺序:', host.state.order.join(' → '));

  // 4. 推进发言 + 进入投票
  send(host, { type: 'nextTurn' });
  send(host, { type: 'nextTurn' });
  send(host, { type: 'nextTurn' });
  await wait(host, s => s.turn === 3, '推进到最后一位');
  send(host, { type: 'toVote' });
  await Promise.all(all.map(c => wait(c, s => s.phase === 'voting', '进入投票')));
  console.log('✓ 进入投票');

  // 5. 投票中：只暴露「谁投了」，不暴露「投给谁」
  for (const c of [host, p2, p3]) send(c, { type: 'vote', targetId: 'p4' });
  await wait(host, s => s.voteCast.length === 3, '三票已投');
  assert(host.state.phase === 'voting', '还未唱票');
  assert(!('votes' in host.state), '状态中不得包含 votes 字段');
  assert(host.state.tally === null, '唱票前不得暴露 tally');
  console.log('✓ 投票过程脱敏正常（仅公布已投人数）');

  send(p4, { type: 'vote', targetId: 'host' });
  await Promise.all(all.map(c => wait(c, s => s.phase === 'reveal', '唱票')));
  assert(host.state.tally.counts.p4 === 3, 'p4 应得 3 票');
  const out = host.state.players.find(p => p.id === 'p4');
  assert(!out.alive, 'p4 应出局');
  for (const c of all) {
    const po = c.state.players.find(p => p.id === 'p4');
    assert(po.role !== null && po.word !== null, '出局者身份应对所有人公开');
  }
  console.log('✓ 唱票完成，p4 出局身份公开:', out.role);

  // 6. 断线重连
  const back = await makeClient('p2');
  send(back, { type: 'hello', playerId: 'p2', code });
  await wait(back, s => !!s.code, '重连');
  assert(back.state.me.id === 'p2', '重连后应恢复身份');
  assert(back.state.phase === 'reveal', '重连后应恢复到当前阶段');
  console.log('✓ 断线重连恢复成功');

  // 7. 推进到游戏结束
  let guard = 0;
  while (host.state.phase !== 'ended' && guard++ < 6) {
    const s = host.state;
    if (s.phase === 'reveal') {
      send(host, { type: 'nextRound' });
      await wait(host, x => x.phase !== 'reveal', '下一轮');
    } else if (s.phase === 'describing') {
      send(host, { type: 'toVote' });
      await wait(host, x => x.phase === 'voting', '再投票');
    } else if (s.phase === 'voting') {
      const alive = host.state.players.filter(p => p.alive);
      const target = alive[alive.length - 1].id;
      for (const p of alive) {
        const c = byId[p.id] || (p.id === 'p2' ? back : null);
        if (!c) continue;
        send(c, { type: 'vote', targetId: p.id === target ? alive[0].id : target });
      }
      await wait(host, x => x.phase === 'reveal', '唱票结束');
    }
  }
  assert(host.state.phase === 'ended', '游戏应正常结束');
  assert(['civ', 'spy'].includes(host.state.winner), '应产生胜方');
  assert(host.state.players.every(p => p.role !== null), '结束后所有身份应公开');
  console.log('✓ 游戏结束，身份全部揭晓，胜方:', host.state.winner,
    '| 身份全揭晓:', host.state.players.map(p => p.name + '=' + p.role).join(', '));

  // 8. 再来一局
  send(host, { type: 'restart' });
  await wait(host, s => s.phase === 'dealing' && s.round === 0, '再来一局');
  console.log('✓ 再来一局发牌正常');

  all.forEach(c => c.ws.close());
  back.ws.close();
  console.log('\n全部验证通过 ✅');
})().catch(err => {
  console.error('\n验证失败 ❌', err.message);
  process.exit(1);
});
