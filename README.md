# Gemini Web Auto-Confirm (`gemini_auto_confirm.user.js`)

Full-Auto Gemini Web (`https://gemini.google.com/*`) Task & Chat Mode assistant (**v1.13.0**) for Violentmonkey, Tampermonkey, Safarier, and MV3 `world: "MAIN"` browser extensions.

## One-Click Install / Auto-Update

- **GitHub Latest Release (Recommended)**: [`gemini_auto_confirm.user.js`](https://github.com/acam-infra/gemini-auto-confirm/releases/latest/download/gemini_auto_confirm.user.js)
- **jsDelivr Fastly CDN Mirror**: [`gemini_auto_confirm.user.js` (`v1.13.0`)](https://fastly.jsdelivr.net/gh/acam-infra/gemini-auto-confirm@v1.13.0/gemini_auto_confirm.user.js)

## What's New in v1.13.0

- **Configurable Default Behavior (Mode + Model + Thinking Effort)**:
  - **Default Mode (`默认模式`)**: Choose **`任务 (Task)`**, **`对话 (Chat)`**, or **`保持默认 (不切)`** for new `/app` conversations, with bidirectional respect when you manually toggle `对话` / `任务`.
  - **Default Model (`默认模型`)**: Choose **`Neon`**, **`Carbon`**, **`Helium`**, **`Argon`**, **`自动 / Auto`** (Chat mode), **`Pro`**, **`Flash`**, **`Thinking`**, **`保持默认 (不切)`**, any **dynamically discovered model** from your account's dropdown menu, or a **custom keyword / 16-hex `data-mode-id`**.
  - **Default Chat Thinking Effort (`对话思考`)**: Choose **`高 (High)`**, **`中 (Medium)`**, **`低 (Low)`**, or **`保持默认 (不切)`** with `BardVeMetadataKey` enum + bilingual label matching.
  - **In-Page Visual Selector & Apply Now (`↺ 立即应用`)**: Click the bottom-right status pill to open the control panel (100% Trusted Types / CSP safe, zero `innerHTML`), switch dropdowns with instant cross-tab `BroadcastChannel` + `localStorage` sync, and seamlessly migrate legacy `v1.9`–`v1.12` settings.
- **Swarm Auto-Confirm Hardening (v1.12+)**:
  - Unmount-stable DOM `WeakMap` fingerprints, background-tab 60s throttle escape, `<action-card>` & blocked `<remy-subagents-status-row>` auto-expand, full pointer+mouse event chain, and route-generation isolation.

## Console / Automation API (`window.__geminiAutoConfirm`)

```js
window.__geminiAutoConfirm.getDefaultsConfig();
window.__geminiAutoConfirm.getDiscoveredModels();
window.__geminiAutoConfirm.setDefaultsConfig({
  mode: 'task',    // 'task' | 'chat' | 'keep'
  model: 'carbon', // 'neon' | 'carbon' | 'helium' | 'argon' | 'auto' | 'keep' | 'id:<modeId>' | 'text:<kw>'
  effort: 'high',  // 'high' | 'medium' | 'low' | 'keep'
});
window.__geminiAutoConfirm.applyDefaultsNow();
```
