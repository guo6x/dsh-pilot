# 🛩️ dsh-pilot — 给你的 DSH agent 一双会开车的手

[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com) [![dsh-recommend](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fzp-home%2Fdsh-recommend%2Fmain%2Fdata%2Fbadges%2Fguo6x__dsh-pilot.certified.json)](https://github.com/zp-home/dsh-recommend) [![dsh score](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fzp-home%2Fdsh-recommend%2Fmain%2Fdata%2Fbadges%2Fguo6x__dsh-pilot.json)](https://github.com/zp-home/dsh-recommend) [![ci](https://github.com/guo6x/dsh-pilot/actions/workflows/ci.yml/badge.svg)](https://github.com/guo6x/dsh-pilot/actions/workflows/ci.yml) [English](README.md) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 插件

让 agent 在 DSH 对话里**操控真实浏览器**：打开网页、把页面当结构化文本读（带**编号元素列表**）、按**编号**点击输入（不用猜 CSS）、按键、后退/刷新/等待、执行 JS、截图——你在 Web GUI 的可拖拽**驾驶舱面板**里实时围观，随时接管。

- 🚀 **一条命令安装** —— `dsh plugin --profile web add github:guo6x/dsh-pilot`
- ⚡ **零运行时依赖** —— 走 Node ≥ 22 原生 WebSocket 直连 CDP，用你机器上已有的 Edge/Chrome
- 🔑 **插件无需 API key** —— 浏览器控制在本机进行，不需要视觉模型；访问网站仍会产生正常网络流量
- 📖 **文本优先设计** —— agent 读的是 DOM 快照（标题/URL/正文/链接 + 编号元素），**纯文本模型**照样上网，不烧视觉 token
- 🎯 **按编号交互** —— 点击/输入全部指向快照编号，过期编号报错并提示重取快照
- 📝 **表单更懂人话** —— 可按 label、aria-label、placeholder、name 或 id 一次填写多个字段，也能按编号上传文件
- 🧭 **完整导航套件** —— 后退、刷新、等待工具 + 内置页面落定等待，真实上网流程全覆盖
- 👀 **人在环中** —— 驾驶舱实时截图、地址栏、操作日志、会话切换器，agent 的一举一动都看得见
- 🧩 **按会话隔离** —— 每个 agent 会话独立浏览器，并行会话互不抢页面

## 先看它怎么工作

打开 ✈️ 驾驶舱、启动隔离浏览器，页面变化全程可见。多个 agent 同时上网时，录屏还演示了锁定某个会话，再切回自动跟随。

![dsh-pilot 驾驶舱演示：浏览器操控与会话切换](docs/demo.gif)

## 安装——复制、粘贴、验收

要求：Node ≥ 22、已安装 Edge 或 Chrome。必须安装到**当前实际运行的 profile**，不能只看它是不是叫 `web`。当前支持的分发渠道是本 GitHub 仓库；npm 上不带作用域的 `dsh-pilot` 属于另一个项目，**不要按裸包名安装**。

独立 CLI 的 web profile：

```sh
dsh plugin --profile web add "github:guo6x/dsh-pilot#v0.7.4"
```

桌面版请用应用自己的插件安装入口，向当前桌面 profile 添加本仓库的 GitHub 来源；另装一个 `web` profile 不会更新正在用的桌面版。若 PATH 中没有 `dsh`，使用 DSH 安装目录随附的 CLI，不要为了获得本插件而安装同名 npm 包。

按安装器要求重新加载／重启**当前 DSH 宿主**，刷新页面，再新开一个对话。侧栏 ✈️ 按钮只证明客户端面板加载了；下面的首个任务还会验证宿主工具和真实浏览器。仓库已提交 `lib/`，并通过包的 bundle patch 挂载，Git 安装不需要现场构建。

### 第一条安全任务

> 打开 `https://example.com`，按实际页面报告标题、最终 URL 和第一个可见链接，不要假设网页文案。不要跟随链接、上传文件或提交表单。最后调用 `pilot_close`，告诉我是否还有待处理的清理。

验收信号：有真实快照、驾驶舱显示同一页面，随后浏览器停止且 `cleanupPending: false`。公开网页可能换语言、换文案，不能拿某一句固定宣传文字判断安装是否成功。

### 升级、核对与卸载

```sh
# 显式从本仓库升级，再重新加载当前宿主
dsh plugin --profile web add "github:guo6x/dsh-pilot#v0.7.4"
dsh plugin --profile web list dsh-pilot

# 先关闭隔离浏览器／停止宿主，再从同一 profile 卸载
dsh plugin --profile web remove dsh-pilot
```

桌面版在同一个插件安装入口升级／卸载。先关闭隔离浏览器，再卸载插件。用户保存的截图、下载文件属于输出，不是浏览器 profile 缓存，`pilot_close` 和卸载不会代删。需要回退时使用自己已验收过的 Git tag／commit；“依赖安装成功”不等于“运行中的宿主已经加载新代码”。

### 看不到工具、面板或浏览器时

- 核对**当前运行的 profile**、安装来源／版本和宿主启动日志，并检查新对话是否有 `pilot_open`；只有图标不能证明宿主已激活。
- 宿主插件升级后重新加载／重启宿主；只刷新网页不够。
- Edge／Chrome 不在标准路径时，设置 `DSH_PILOT_BROWSER` 为已有可执行文件的绝对路径，或在插件行配置 `edgePath`。
- 0.7.3 的 `ctx.config` 读取可能导致新版 DSH 上挂载失败；请升级到 0.7.4 或更新版本，不要凭空添加名为 `config` 的服务。

## 60 秒看到它工作

要验证真实的预发布表单，可以给 agent 一个有边界的任务：

> 打开我们的 staging 报名表。填写联系信息，上传已授权的简历 `C:\\path\\to\\resume.pdf`，核对已填内容，**在最终提交前停下**。

agent 拿到的是页面的结构化证据，用 label 和快照编号交互，不会盲猜；驾驶舱则让你随时围观或一键停止浏览器。

## 它和普通浏览器自动化有什么不同

| 常见翻车点 | dsh-pilot 的做法 |
|---|---|
| agent 猜 CSS 选择器，悄悄点错元素 | 返回可见元素的编号快照；动作按编号执行，过期编号会明确报错 |
| 填一张表要反复逐字段调用 | `pilot_fill` 按人类字段名匹配，一次填写文本框、文本域和下拉框 |
| 浏览器自动化像黑箱，人在外面看不见 | 驾驶舱实时显示页面、URL、状态和最近操作 |
| 加浏览器能力要带框架和云端账号 | 直接使用 Node 22 原生 WebSocket + 本机 Edge/Chrome：零运行时依赖、零 API key |

## agent 得到的工具

| 工具 | 作用 |
|---|---|
| `pilot_open` | 打开网址（首次自动拉起浏览器），返回标题/URL/正文快照 |
| `pilot_snapshot` | 把当前页面读成文本：标题、URL、可见文本（8k 字符）、链接、**编号元素列表（refs）**，以及相对上次快照的**变化摘要** |
| `pilot_diff` | 只报告相对上次快照的变化（URL/标题/文本增量、新增/消失的元素）——不重读整页就能判断动作是否生效 |
| `pilot_click` | 按**快照编号**（或 CSS 选择器）点击元素，先滚动到可视区 |
| `pilot_type` | 按**快照编号**（或选择器）往输入框打字（原生 value setter，React/Vue 表单能感知） |
| `pilot_fill` | 按字段 label/aria-label/placeholder/name/id 批量填写文本框、文本域和下拉框 |
| `pilot_upload` | 按**快照编号**（或选择器）向文件输入上传 1–10 个绝对路径文件（总计上限 100 MB） |
| `pilot_press` | 按键（Enter/Tab/Escape/方向键/单个字符） |
| `pilot_back` | 后退一页，等页面落定后返回 URL/标题 |
| `pilot_reload` | 刷新当前页，等页面落定 |
| `pilot_wait` | 等待 N 毫秒（1–30000），让异步内容加载完再动手 |
| `pilot_wait_for` | 等待页面文本、可见元素或 URL 条件满足，替代盲等 |
| `pilot_assert` | 立即验证页面文本、可见元素或 URL 条件是否满足 |
| `pilot_screenshot` | 存 PNG 并返回路径（给有视觉的模型或人看） |
| `pilot_download` | 下载资源（默认当前页），走页面自己的 fetch——继承会话 Cookie；上限 20 MB |
| `pilot_eval` | 页面里执行 JS，拿 JSON 结果 |
| `pilot_close` | 关掉浏览器；下次调用自动重启 |

agent 直接用大白话说需求即可：*"打开登录页，填表，点提交，读出结果"* —— 工具动词和这句话一一对应。

## 人得到什么

可拖拽驾驶舱浮窗：实时截图（2 秒刷新）、当前 URL + 标题、启动/关闭按钮、地址栏、最近操作日志。多个会话同时开车时，可手动查看任意一个，或选择**最近活跃**继续自动跟随 agent。不想让它开了，一键关掉；想自己上手，随时接管。

## 浏览器模式与可执行文件

默认无头运行，常规自动化不会弹窗。想看真实、可拖动的浏览器窗口，在**启动宿主前**设置 `DSH_PILOT_HEADED=1`，或给现有 Pilot 插件行增加配置（不要拿它替换整个 profile）：

```yaml
- id: pilot
  name: dsh-pilot
  config:
    headed: true
    windowWidth: 1280
    windowHeight: 720
    # edgePath: "C:/Program Files/Google/Chrome/Application/chrome.exe"
```

`windowWidth`／`windowHeight` 只设置有头窗口的初始尺寸，默认 1440×900，接受不超过 16384 的正整数，否则回退默认值。`headed: false` 可覆盖环境变量，强制无头。浏览器不在标准路径时，配置 `edgePath` 或 `DSH_PILOT_BROWSER`；指定文件不存在会明确报错，不会悄悄换用另一个浏览器。无论哪种模式都使用独立的临时 profile，不会附着到你的个人浏览器。

## 已知限制

- **每会话单标签**：ref 编号绑定当前页面，切标签会让编号失效。需要第二个上下文？开个子代理——每个 agent 会话自带独立浏览器。
- **默认无头，可选有头**：驾驶舱是截图与控制面板，不是完整远程桌面；有头模式会另开一个本机窗口。
- **面板默认显示最近活跃会话的浏览器**：每个会话仍是独立实例；会话多时可手动锁定任意一个，选择**最近活跃**即可恢复自动跟随。

## 原理

```
DSH 对话 ──pilot_* 工具──▶ 宿主插件 ──CDP(原生 WebSocket)──▶ headless Edge/Chrome
    ▲                             │
    └── 结构化文本快照 ◀───────────┘
GUI 驾驶舱 ◀──/dsh-pilot/state + /dsh-pilot/shot.png（仅回环）──┘
```

- 以独立临时 profile 启动 Edge／Chrome，由 Chromium 原子分配调试端口，再核对私有端点标识。停止时等待所属进程退出并重试 profile 删除，失败会保留记录、提示并排队重试；拒绝退出的浏览器也会保持可达，由下一次关闭重试。只差 profile 未删时，`disposeAll` 返回 `cleanupPending`，不会宣称已完全清理。旧目录清扫必须有有效所有权标记，且记录的宿主和浏览器进程均已退出；仅凭目录年龄不会删除。未标记的历史目录，以及启动最初一刻崩溃、尚未记录浏览器 pid 的标记目录，都留给人工审核：确认没有浏览器在跑后，手动删除 `%TEMP%/dsh-pilot-*`。
- 浏览器池上限为 8 个会话。从未启动或已经停止的会话优先淘汰；有真实浏览器的会话只在空闲超过一分钟后才淘汰，绝不在任务步骤之间停掉；八个槽位全忙时，新会话会收到明确报错，而不是杀掉别人的页面。
- 宿主注册 17 个工具 + 仅回环的 HTTP API（`/dsh-pilot/*`，非回环客户端一律 403）。
- 客户端是注册在 `sidebar.footer.action` + `shell.overlay` 的小浮窗。

## 安全说明

- 驾驶舱输入日志只记元数据，不留键入正文；常规元素标签与点击结果不会回显密码框值。主动执行 JavaScript 和 DSH 自身的工具参数日志属于另外的能力。
- 有头、无头模式均使用**独立临时 profile**，不会附着到个人浏览器会话。
- 驾驶舱路由与 DSH 共用监听器，但会核对回环来源、本地 Host／端口、匹配的 Origin 和同源 Fetch Metadata；写请求必须是 JSON。不要把这些接口代理到公网。这不能防御已经在你电脑上运行的其他本地程序。
- `pilot_open` 只收 http(s) URL；`pilot_eval` 在页面上下文执行 JS（相当于你自己开 DevTools——别让 agent 去你不信任的页面）。
- `pilot_upload` 只接收现有的绝对路径普通文件；仅把用户已授权的文件上传到当前站点。
- 插件不额外接入遥测服务或云 API key；网页、上传和下载仍会访问你指定的网站，DSH 也可能把工具输出交给配置的模型。网页内容是不可信数据，不能当成新的 agent 指令。

## 开发

```sh
pnpm install
pnpm test             # 构建、单元／HTTP 契约、真实本地网页流程、包内容检查
```

MIT 协议。发现问题或有好点子，直接提 issue。

## 相关资源

- 中文实录（掘金）：[我给我的 agent 装了双手：零依赖浏览器操控插件开发记](https://juejin.cn/post/7674905370994982927)
