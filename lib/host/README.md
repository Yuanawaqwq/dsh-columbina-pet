# 宿主开发地图

DSH 加载 [入口](../index.js) 后调用 `apply(ctx)`。入口负责创建本次激活的服务、挂接事件与路由、卸载时释放资源。HTTP 和桌面桥接共用 `handlePetRoute`。业务模块通过参数接收所需能力，不反向导入入口。

| 要改什么 | 先看哪里 | 怎么验证 |
| --- | --- | --- |
| 配置合并、保存和强制恢复 | [config](config.js)、[config-route](config-route.js) | `node test/run.mjs config-put` |
| 语音偏好、存储代次、冲突 | [voice-prefs](voice-prefs.js)、[跨进程锁](../voice-prefs-lock.js) | `node test/run.mjs prefs` |
| 音轨清单、安装和修复 | [voice-pack](../voice-pack.js)、[安装器](../../scripts/ensure-voice.mjs) | `node test/run.mjs voice` |
| 用量来源、缓存与单价、汇总 | [usage](usage.js)、[usage-ledger](usage-ledger.js)、[usage-history](usage-history.js)、[usage-pricing](usage-pricing.js) | `node test/run.mjs usage` |
| 余额查询和服务商注册 | [balance](balance.js) | `node test/run.mjs balance` |
| 动作、播放回执和工作状态 | [actions](actions.js)、[presence](presence.js)、[state](state.js) | `node test/run.mjs anim-dwell`、`node test/run.mjs state-poll` |
| 菜单扩展和宠物控制权 | [menu](menu.js)、[lock](lock.js) | 在隔离宿主核对注册、释放与再次启用 |
| 对话、碎碎念、时间和表情 | [conversation](conversation.js)、[AI 定时生成](whisper-poll.js)、[calendar](calendar.js)、[memes](memes.js) | 用本地替身检验宿主调用。开启 AI 后，网页和桌面按窗口上报可见宠物，每 15 秒续期，45 秒未续期即失效。过期或清理桌面时另存最近 256 个窗口的末次序号，拒绝迟到的旧上报。定时生成和字幕回归用 `node test/run.mjs whisper` |
| 桌面进程、路径和日志 | [desktop](desktop.js)、[助手主进程](../../runtime/electron-helper/main.js)、[storage](storage.js)、[diagnostics](diagnostics.js) | `node test/run.mjs helper`，再在隔离桌面切换显示方式、保存配置并测试回调断联 |
| HTTP 响应、编码和媒体分段 | [http](http.js)、[两端 Range](../shared/range.cjs) | 分别跑 `range`、`body-encoding`、`cors-guard` |
| 启动快照和磁盘变化 | [build-info](build-info.js) | `node test/run.mjs healthz-fields` |

## 模块边界

- 桌面助手通过 stdout 请求、本机 HTTP 回调接收应答。IPC 只传退出或带请求编号的失败通知。回调投递限时 5 秒，业务等待仍为 45 秒。投递失败只记录类别或 HTTP 状态，不重发操作。切换显示方式时先让助手销毁托盘，等进程退出再重启。3 秒未退出则强制结束，最多再等 1 秒。

- 宿主保存权威状态。每次激活单独创建带注册表、定时器或存储身份的服务。仅把需要的能力传给路由，例如配置保存完成后通知桌面刷新。
- `/state` 首次读取、有变化或旧客户端访问时返回完整快照。长轮询带 `compact=1` 且版本未变时仅返回 `counter`。两端保留原基线，下一次有新版本仍正常派发。写入时替换该宠物的条目，已发给等待者的快照不能跟着后续写入变化。
- [桌面桥接](../../runtime/electron-helper/bridge-request.js) 等本地回调端口就绪再发请求。超过两秒仍未就绪时，等待中的请求失败，之后只处理新请求。渲染器可重试读取配置，业务写入不自动重发。
- 启动时完整性检查和语音包标记刷新共用一次加锁扫描。锁忙或标记写入失败时仍需独立复核文件是否齐全。手动检查和修复继续按实际文件判断。
- [用量账本](usage-ledger.js) 每次持锁读盘并重新解析控制行。已解析的条目仅在原始字节前缀逐字节相同时复用。超过 4 MiB 或 5000 行的数据仍能读取，但不保留解析缓存。历史补全须复制命中的行，不得把补全结果写入缓存或磁盘。
- 偏好读写在同一把文件锁内处理。直接调用处理器的单元测试使用内存文件系统，跨进程用例会另起进程争用真实的临时目录。
- [用量面板](../../runtime/electron-helper/usage.js) 由桌面和网页共用。仅宿主记录和汇总，界面经 `/usage` 查询或变更设置。会话只接收终态事件，桌宠直接调用只从生成入口记账。历史统计按需使用 sessionQuery，只读每个会话自己的事件，按同一去重键与账本合并。先逐请求筛选和计价，再按会话与轮号归组。归组不改变请求数。内置峰谷表与余额共用北京时间时段。余额经 deepseekAccount 单独查询。不要把请求、回复或余额传给存储层。
- 设置面板的布局和快捷入口在 [voice.js](../../runtime/electron-helper/voice/voice.js) 的 `pet/settings` 段。与用量面板共用的标题栏拖动、配色和主题按钮在 [usage.js](../../runtime/electron-helper/usage.js) 的 `pet/panel-theme` 段。桌面先加载 usage.js，再加载 voice.js。
- 网页入口仍是单个经典脚本。修改桌面共享段后，运行 `npm run sync:shared`，检查 [同步清单](../../scripts/check-runtime.mjs) 和生成的网页差异。平台专属的播放、DOM 与输入逻辑各自保留。
- 语音标题、正文、字幕和菜单编号分别核对。台词优先采用官方译文，避免把按钮简写用于台词。菜单省略的句末省略号不影响标题查找。
- `npm run check` 仅读取文件。优先在测试中导入正式模块，用行为断言验证输入、结果和副作用。完整回归用 `npm test`。
