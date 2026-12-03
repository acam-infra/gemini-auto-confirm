# Gemini Web Auto-Confirm Userscript (`v1.10.0`)

面向 Google Gemini 网页版（`https://gemini.google.com/*`）的长程任务自动确认、默认模式切换与后台状态追踪油猴脚本，兼容 Chrome（Violentmonkey / Tampermonkey）与 WebKit/Safarier `WKUserScript`。

## 一键安装（Violentmonkey / Tampermonkey）

* **最新正式版直链安装**：[点击安装 `gemini_auto_confirm.user.js`](https://github.com/acam-infra/gemini-auto-confirm/releases/latest/download/gemini_auto_confirm.user.js)
* 安装后脚本内置 `@downloadURL` 与 `@updateURL`，后续发布新 Release 时浏览器油猴扩展可自动检查更新。

## 核心能力

1. **自动确认工具/权限卡片（Action Ledger 防重状态机）**
   * 默认采用单次原生 `btn.click()`，避免 Angular Material / CDK 组件因多事件连发产生双触发。
   * 基于回复轮次与去图标/计时文本签名生成稳定业务指纹，配合 `pending / confirmed / unknown` 10 分钟会话锁与 `BroadcastChannel` 跨标签页同步，超时转 `unknown` 严禁对非幂等确认卡盲目复点。
   * 内置高危命令正则保护（可按需开启）与 ARIA 防误点护栏（自动排除折叠/展开 `[aria-expanded]`、下拉菜单 `[aria-haspopup]`、复制/取消/删除/反馈等非确认按钮）。
2. **零状态默认切换（Task + Neon）**
   * 新建对话时自动切换至「任务（Task）」模式并选择目标模型，自动避让用户输入并在切换完成后保留输入框焦点。
3. **低开销分层 `MutationObserver` + 零 CSP 报错后台保活**
   * 过滤脚本自身 UI 与 `<head>` 变更，按确认卡（120ms）/ 状态变化（500ms）/ 流式文本（1800ms）三级节流调度，不引入可能触发严格 CSP 拦截的 Blob Web Worker。
   * 90s 多标签页 Leader 租约（适配 Chrome 60s 后台强节流）+ 120s 睡眠/冻结检测与唤醒缓冲。
4. **单步卡死三段式自愈**
   * 支持超时自动刷新 → Stop 后置轮询确认 → 跨刷新幂等锁发送 `continue` → 4.5s 渐进校验与 120s 失败冷却防死循环。
5. **Agent Traces 可视化面板**
   * 右下角悬浮角标与可展开 Traces 面板：实时展示运行/思考耗时、内容静默计时、活跃信号标签、最近事件时间线，支持一键暂停/恢复、滚到底部与手动刷新。

## 隐私与安全声明

* 脚本完全在浏览器本地运行，不向任何第三方服务器发送对话内容或账号凭据；
* 仅使用浏览器本地 `localStorage` / `sessionStorage` 与同源 `BroadcastChannel` 维护开关配置与多标签页防重锁；
* `@grant none`，不请求额外特权扩展权限。

## License

MIT
