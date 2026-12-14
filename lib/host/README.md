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
| 对话、碎碎念、时间和表情 | [conversation](conversation.js)、[calendar](calendar.js)、[memes](memes.js) | 用本地替身检验宿主调用。字幕回归用 `node test/run.mjs whisper` |
| 桌面进程、路径和日志 | [desktop](desktop.js)、[storage](storage.js)、[diagnostics](diagnostics.js) | `node test/run.mjs diag-helpers`，再启动隔离桌面 |
| HTTP 响应、编码和媒体分段 | [http](http.js)、[两端 Range](../shared/range.cjs) | 分别跑 `range`、`body-encoding`、`cors-guard` |
| 启动快照和磁盘变化 | [build-info](build-info.js) | `node test/run.mjs healthz-fields` |

## 模块边界

- 宿主保存权威状态。每次激活单独创建带注册表、定时器或存储身份的服务。仅把需要的能力传给路由，例如配置保存完成后通知桌面刷新。
- 偏好读写在同一把文件锁内处理。直接调用处理器的单元测试使用内存文件系统，跨进程用例会另起进程争用真实的临时目录。
- [用量面板](../../runtime/electron-helper/usage.js) 由桌面和网页共用。仅宿主记录和汇总，界面经 `/usage` 查询或变更设置。会话只接收终态事件，桌宠直接调用只从生成入口记账。历史统计按需使用 sessionQuery，只读每个会话自己的事件，按同一去重键与账本合并。先逐请求筛选和计价，再按会话与轮号归组。归组不改变请求数。内置峰谷表与余额共用北京时间时段。余额经 deepseekAccount 单独查询。不要把请求、回复或余额传给存储层。
- 设置面板的布局和快捷入口在 [voice.js](../../runtime/electron-helper/voice/voice.js) 的 `pet/settings` 段。与用量面板共用的标题栏拖动、配色和主题按钮在 [usage.js](../../runtime/electron-helper/usage.js) 的 `pet/panel-theme` 段。桌面先加载 usage.js，再加载 voice.js。
- 网页入口仍是单个经典脚本。修改桌面共享段后，运行 `npm run sync:shared`，检查 [同步清单](../../scripts/check-runtime.mjs) 和生成的网页差异。平台专属的播放、DOM 与输入逻辑各自保留。
- 语音标题、正文、字幕和菜单编号分别核对。台词优先采用官方译文，避免把按钮简写用于台词。菜单省略的句末省略号不影响标题查找。
- `npm run check` 仅读取文件。优先在测试中导入正式模块，用行为断言验证输入、结果和副作用。完整回归用 `npm test`。
