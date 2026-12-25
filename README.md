# Gemini Web Auto-Confirm (`gemini_auto_confirm.user.js`)

Full-Auto Gemini Web (`https://gemini.google.com/*`) Task & Chat Mode assistant (**v1.15.0**) for Violentmonkey, Tampermonkey, Safarier, and MV3 `world: "MAIN"` browser extensions.

## One-Click Install / Auto-Update

- **GitHub Latest Release (Recommended)**: [`gemini_auto_confirm.user.js`](https://github.com/acam-infra/gemini-auto-confirm/releases/latest/download/gemini_auto_confirm.user.js)
- **jsDelivr Fastly CDN Mirror**: `https://fastly.jsdelivr.net/gh/acam-infra/gemini-auto-confirm@v1.15.0/gemini_auto_confirm.user.js`

## What's New in v1.15.0 (Zero-Focus & Background-Tab Auto-Confirm Engine)

- **3-Layer Unthrottled Background Dispatch & Anti-Freeze Engine**:
  1. **`MessageChannel` Zero-Clamping Urgent Task Queue**: Bypasses Chromium's 1s–60s background `setTimeout` Intensive Wake Up Throttling on confirmation card mutations and cascades multi-card Swarm batches via `MutationObserver` + `MessageChannel` in `< 30ms` even when `setTimeout` is completely frozen.
  2. **Cross-Tab `BroadcastChannel` Heartbeat Relay (`bg-pulse` + `LEDGER_UPDATE`)**: Any visible Gemini tab relays a deduplicated 1.5s I/O pulse to hidden sibling tabs (`0–1ms` IPC delivery, zero timer throttling) to drive retry deadlines, confirmation polling, and watch evaluations, while content-anchored `LEDGER_UPDATE` prevents cross-tab duplicate clicks.
  3. **Active-Task Local Loopback `RTCPeerConnection` Keepalive**: Automatically opts actively running background tasks out of Chromium's 5-minute 60s timer freeze & tab discarding (zero STUN/network traffic, zero audio icon, and immediately closes upon `COMPLETED`/`ERROR`/`IDLE` so idle tabs consume zero resources).
- **Eliminate Stale `DIV.ql-editor` Focus Poisoning & Occluded `0x0` Rect Rejection**:
  - Ignores residual `document.activeElement` (`DIV.ql-editor`) and static selections in hidden tabs (`document.hidden`) and unfocused windows (`!document.hasFocus()`), unblocking background blocked-subagent row expansion, virtual-scroller hydration nudging, and 12s unhydrated confirmation card fast-heal reloads.
  - Allows zero-rect confirmation buttons in occluded/unfocused windows (`Windows Native Window Occlusion` / off-viewport `content-visibility: auto`), scrolls inside the chat container without stealing OS window focus, and preempts dead multi-tab leader leases in `15s` (down from `90s`).
- **Includes all v1.14.0 Status Accuracy & Oscillation Latch Fixes + v1.13.0 Configurable Default Mode, Model & Thinking Effort**.
