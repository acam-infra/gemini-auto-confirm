# Gemini Web Auto-Confirm (`gemini_auto_confirm.user.js`)

Full-Auto Gemini Web (`https://gemini.google.com/*`) Task & Chat Mode assistant (**v1.17.2**) for Violentmonkey, Tampermonkey, Safarier, and MV3 `world: "MAIN"` browser extensions.

## One-Click Install / Auto-Update

- **GitHub Latest Release (Recommended)**: [`gemini_auto_confirm.user.js`](https://github.com/acam-infra/gemini-auto-confirm/releases/latest/download/gemini_auto_confirm.user.js)
- **jsDelivr Fastly CDN Mirror**: `https://fastly.jsdelivr.net/gh/acam-infra/gemini-auto-confirm@v1.17.2/gemini_auto_confirm.user.js`

## What's New in v1.17.2 (Live-Telemetry Hardening + Background `.pending` Penetration & Multi-Agent Swarm Progression Fix)

- **Zero-Leak `ProcessSession` Tracker & Zero-False-Nudge `.pending` Guard (`v1.17.2`)**:
  - Replaced unbounded `activeProcessSessions` counter with TTL-pruned session token tracking (`loadend` + `xhr.open()` re-open cleanup + `try/catch` send guard + 15s freshness gate `hasLiveProcessSession()`), eliminating live-observed `activeProcessSessions` counter leaks that could blind `DELAY` detection.
  - Stopped `nudgeUnhydratedConfirmCards()` and `inspectConversationContent()` from misclassifying already-confirmed (disabled) `.pending` cards and their residual `<p class="pending">` prompt as unhydrated cards, eliminating redundant background hydration nudges and reloads after successful `.pending` clicks.
  - Added `gacPendingClicks` and `gacStatus` to `documentElement.dataset` for cross-world (`USER_SCRIPT` ↔ `MAIN`) telemetry visibility.

- **Background `rAF`-Frozen `.pending` Confirmation Card Penetration**:
  - In hidden Chromium tabs (`document.hidden === true`), `requestAnimationFrame` freezes at 0 FPS, leaving Gemini's streaming reveal wrappers (`div.attachment-container.action-card.pending` / `response-element.no-md.pending`) stuck at `display: none` even after `<remy-confirmation-card-v2>` and its enabled `允许` button are fully hydrated in the DOM.
  - `isElementVisible()` now safely penetrates `.pending` reveal wrappers **only** for known confirmation card selectors in background/unfocused tabs (strictly excluding `.unknown` / `<elicitations>`, `.collapsed`, `[inert]`, `[hidden]`, and `[aria-hidden="true"]`), immediately advancing deadlocked Swarm subagents without waiting for tab focus.
  - Fixed `p.pending` prompt detection (`textContent` instead of `innerText` which returns `""` on `display: none`) and added open-ShadowRoot text collection to `isBlockedByDangerGuard()`.
- **Multi-Agent Swarm Concurrent Queue & Verification State Machine (`activeVerifyPolls` + `drainSeq`)**:
  - Replaced single-slot `activeVerifyPollFn` with multi-entry `activeVerifyPolls` Map so **every** concurrent in-flight Swarm confirmation card receives 0ms `MutationObserver` + `BroadcastChannel` + network-signal verification instead of being orphaned into throttled `setTimeout`.
  - Isolated per-card queue progression with monotonic `drainSeq` and atomic `activeAdvanceQueueFn(false)` handoff so a slow Card 1 can never clear Card 2's `confirmQueuePaceTimer` or trigger premature advancement.
  - Added adaptive background/Swarm verification deadline (`4.2s`), pre-retry re-verification in `fireRetry()` (zero duplicate clicks on delayed RPC), sibling reject-button disabled & post-approve text checks, and mid-sequence `isConnected`/`disabled` guards inside `dispatchRobustClick()`.
- **Atomic Action-Group Selection, Safe Subagent Expansion & Swarm `DELAY` Latch Guard**:
  - `collectConfirmButtonsInCard()` picks **one** canonical primary approval button per distinct action group (`.button-row` / `.button-group` / `confirmation-split-button`), eliminating dual-click conflicts on cards offering both `允许一次` and `始终允许` while preserving multi-row Swarm batch draining.
  - `tryExpandBlockedSubagentRows()` covers both `<remy-subagents-status-row>` and live `.subagent-content` items using explicit collapsed triggers (`[aria-expanded="false"]`) only, preventing accidental collapse or unrelated clicks.
  - Confirmation clicks now immediately unlock stale `ERROR`/`DELAY` completion latches and keep WebRTC background keep-alive active while Swarm agents continue producing confirmation cards.
- **Includes all v1.16.0 (`document-start` passive network sniffer + background Pointer+Click) / v1.15.0 / v1.14.0 / v1.13.0 features**.
