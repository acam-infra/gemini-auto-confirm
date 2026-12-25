# Gemini Web Auto-Confirm (`gemini_auto_confirm.user.js`)

Full-Auto Gemini Web (`https://gemini.google.com/*`) Task & Chat Mode assistant (**v1.14.0**) for Violentmonkey, Tampermonkey, Safarier, and MV3 `world: "MAIN"` browser extensions.

## One-Click Install / Auto-Update

- **GitHub Latest Release (Recommended)**: [`gemini_auto_confirm.user.js`](https://github.com/acam-infra/gemini-auto-confirm/releases/latest/download/gemini_auto_confirm.user.js)
- **jsDelivr Fastly CDN Mirror**: [`gemini_auto_confirm.user.js` (`v1.14.0`)](https://fastly.jsdelivr.net/gh/acam-infra/gemini-auto-confirm@v1.14.0/gemini_auto_confirm.user.js)

## What's New in v1.14.0

- **Stale `sidebar-in-progress` / `aria-busy` Penetration & Infinite-Refresh Elimination**:
  - Penetrates stale `sidebar-in-progress`, `.hotline-card-live-region[aria-busy="true"]`, and zombie `.response-footer.animated` in both foreground and background once explicit finalized DOM markers (`.response-footer.complete`, `follow-up` quick-reply buttons, or `remy-goal-status-footer`) mount with zero active stop/subagent/confirm signals (~3.5s fast completion instead of 35s–75s).
  - Caps `unchangedRefreshStreak` even when `sidebar-in-progress` lingers with `stop=false`, eliminating infinite background reloads, and excludes `accounts.google.com/SignOutOptions` avatar links from sidebar scans.
- **Backend Error / Delay / Interrupted Banner Detection (`⚠️ 响应延迟中断` / `⚠️ 请求异常中断`)**:
  - Detects terminal error/delay turns (such as `"Gemini encountered a delay while processing the request."`, `"Something went wrong"`, timeout/rate-limit banners) without false-triggering on quoted code blocks, immediately latching `ERROR` and cancelling auto-refresh / blind `continue` loops.
- **3-Tier Active vs Quiet-Wait vs Suspected-Stall Visual Grading**:
  - Clearly distinguishes real streaming/thinking (`🟢 运行中` / `🧠 深入思考`) from silent background waiting (`🟡 静默等待` after 45s without `stop-button`) and long silent stalls (`🟠 疑似卡死` after 10m+ without progress), while tracking `<remy-subagents-status-row>` (`subagents-running` / `subagents-blocked` vs `check_circle` done).
- **60-Second Background Trace Oscillation Elimination (`completedLatch`)**:
  - Persists a session-scoped terminal completion/error latch (`completedLatch`) across 60s Chrome background timer wakeups; unlocks immediately only on genuine new turns, `stop-button`, `pending-request`, `pending-confirm`, or trusted user Send / FollowUp (`"是"`) clicks.
- **Configurable Default Behavior (v1.13+)**:
  - Selectable **Default Mode** (`Task` / `Chat` / `Keep`), **Default Model** (`Neon` / `Carbon` / `Helium` / `Argon` / `Auto` / `Keep` + live dropdown discovery & custom matcher), and **Chat Thinking Effort** (`High` / `Medium` / `Low` / `Keep`).
