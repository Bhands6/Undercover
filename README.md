# 谁是卧底 · 联机版

基于 [zhengyi-yang/WhoIsTheSpy](https://github.com/zhengyi-yang/WhoIsTheSpy) 的 **465 对中文近义词词库**，
把单页传设备的界面改造为「每人一台设备」的联机房间玩法。

## 运行

```bash
npm install
npm start
```

打开 <http://localhost:3000>。服务默认监听所有网卡，同一 WiFi 下其他人可用 `http://<你的局域网IP>:3000` 加入。

> 房间状态保存在内存里，进程重启即清空。对外提供服务时需要部署到有公网地址的服务器（部署动作需另行确认）。

## 玩法

1. 房主创建房间，设置人数、卧底数量、是否启用白板。
2. 把 5 位房间码或邀请链接发给朋友，大家各自加入。
3. 人齐后房主发牌；每个人只在自己设备上看到自己的词。
4. 全员确认后轮流用一句话描述，房主推进发言。
5. 全员进入投票，选择匿名保存，投完后公开唱票、出局者亮身份。
6. 平票则在平票者之间重投；卧底全部出局平民胜，只剩两人时卧底胜。

## 技术要点

| 项 | 说明 |
|---|---|
| 运行时 | Node.js 18+，唯一依赖 `ws` |
| 通信 | WebSocket 全双工，房间状态变更后广播 |
| 词库 | `corpora/words-500.txt` → `data/words.json`，465 对，服务端随机抽取且不连续重复 |
| 脱敏 | 服务端按观看者裁剪状态：只发自己的词/身份；投票阶段只公开「谁投了」，不公开投给谁；结束后全员身份公开 |
| 重连 | 浏览器本地保存玩家 ID 与房间码，刷新/断线后自动恢复 |
| 权限 | 发牌、推进发言、开投票、进入下一轮仅房主可操作 |

## 验证

服务运行时：

```bash
npm test
```

自动模拟 4 个客户端走通建房、入房、发牌、描述、投票、唱票、重连、结束、再来一局，并断言身份与投票信息不泄露。

## 文件

- `server.js` — HTTP 静态服务 + WebSocket 房间状态机
- `public/index.html` / `styles.css` / `app.js` — 前端界面与客户端逻辑
- `data/words.json` — 465 对词库
- `test/flow.js` — 联机流程自动化测试

## 来源与许可

词库与原始玩法来自 [zhengyi-yang/WhoIsTheSpy](https://github.com/zhengyi-yang/WhoIsTheSpy)（MIT，© 2017 Zhengyi）。
原始项目为 Python 2 + Flask + SQLite + Redis，本版本用 Node.js 重写服务端并重新设计前端。
