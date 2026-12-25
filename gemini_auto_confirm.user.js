// ==UserScript==
// @name         Gemini Web Auto-Confirm (Tasks / MCP)
// @namespace    https://gemini.google.com/
// @version      1.17.2
// @description  Full-Auto Gemini Web Task/Chat assistant (v1.17.2): Background rAF-frozen .pending card penetration, multi-agent Swarm concurrent verification (activeVerifyPolls + drainSeq isolation), zero-leak ProcessSession tracker, zero-false-nudge confirmed .pending guard, atomic action-group click & Swarm DELAY latch guard
// @match        https://gemini.google.com/*
// @grant        none
// @run-at       document-start
// @downloadURL  https://github.com/acam-infra/gemini-auto-confirm/releases/latest/download/gemini_auto_confirm.user.js
// @homepageURL  https://github.com/acam-infra/gemini-auto-confirm
// @supportURL   https://github.com/acam-infra/gemini-auto-confirm/issues
// @updateURL    https://github.com/acam-infra/gemini-auto-confirm/releases/latest/download/gemini_auto_confirm.user.js
// ==/UserScript==

(() => {
  'use strict';

  // v1.16/v1.17.2: 零修改被动网络嗅探器（document-start 最早挂载，热更新幂等复用，不消费原始响应流；增加 loadend/re-open/TTL 防计数泄漏）
  const NET_SNIFFER_KEY = '__gacNetSnifferV116';
  const netState = window[NET_SNIFFER_KEY] || {
    installed: false,
    lastServerActivityTs: 0,
    lastProcessSessionTs: 0,
    lastBatchExecuteTs: 0,
    lastPunctualTs: 0,
    processSessionEvents: 0,
    batchExecuteEvents: 0,
    punctualEvents: 0,
    networkWakeTriggers: 0,
    activeProcessSessions: 0,
    onSignal: null,
  };
  if (!netState.activeSessionTokens || typeof netState.activeSessionTokens.set !== 'function') {
    netState.activeSessionTokens = new Map();
    // 若是从 v1.16 热重载继承的陈旧泄漏计数，清零避免永久污染 DELAY/卸载判定
    if (netState.activeProcessSessions > 0 && Date.now() - (netState.lastProcessSessionTs || 0) > 15000) {
      netState.activeProcessSessions = 0;
    }
  }
  window[NET_SNIFFER_KEY] = netState;

  let nextNetSessionToken = 1;
  function pruneStaleProcessSessions(now = Date.now()) {
    const tokens = netState.activeSessionTokens;
    if (tokens && typeof tokens.forEach === 'function') {
      for (const [tok, ts] of Array.from(tokens.entries())) {
        if (now - ts > 120000) tokens.delete(tok);
      }
      if (tokens.size > 0 || netState.v1172Tracker) {
        netState.activeProcessSessions = tokens.size;
      } else if (netState.activeProcessSessions > 0 && now - (netState.lastProcessSessionTs || 0) > 45000) {
        netState.activeProcessSessions = 0;
      }
    }
  }

  function hasLiveProcessSession(maxIdleMs = 15000) {
    const now = Date.now();
    pruneStaleProcessSessions(now);
    const recentTs = netState.lastProcessSessionTs || 0;
    return (netState.activeProcessSessions > 0 && now - recentTs < maxIdleMs) || (recentTs > 0 && now - recentTs < 6000);
  }

  function classifyGeminiNetUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    if (rawUrl.includes('/v1/processSession') || rawUrl.includes('GeminiWebService/ProcessSession') || rawUrl.includes('StreamGenerate')) {
      return 'processSession';
    }
    if (rawUrl.includes('/_/BardChatUi/data/batchexecute')) {
      if (/(?:rpcids=|%2C|,)(?:hNvQHb|mXV10b|C3Ol1d|MaZiqc|k81mDb|xNfTUc)/i.test(rawUrl)) {
        return 'batchexecute-task';
      }
      return 'batchexecute';
    }
    if (rawUrl.includes('signaler-pa.clients6.google.com/punctual/')) {
      return 'punctual';
    }
    return null;
  }

  function recordGeminiNetSignal(kind, phase) {
    const now = Date.now();
    netState.lastServerActivityTs = now;
    if (kind === 'processSession') {
      netState.lastProcessSessionTs = now;
      netState.processSessionEvents += 1;
    } else if (kind === 'batchexecute-task' || kind === 'batchexecute') {
      netState.lastBatchExecuteTs = now;
      netState.batchExecuteEvents += 1;
    } else if (kind === 'punctual') {
      netState.lastPunctualTs = now;
      netState.punctualEvents += 1;
    }
    if (typeof netState.onSignal === 'function') {
      try {
        netState.onSignal(kind, phase, now);
      } catch {}
    }
  }

  if (!netState.installed) {
    netState.installed = true;
    netState.v1172Tracker = true;
    try {
      const origFetch = window.fetch;
      if (typeof origFetch === 'function') {
        window.fetch = function gacWrappedFetch(input, init) {
          let url = '';
          try {
            url = typeof input === 'string' ? input : (input && typeof input.url === 'string' ? input.url : '');
          } catch {}
          const kind = classifyGeminiNetUrl(url);
          const p = origFetch.apply(this, arguments);
          if (kind && p && typeof p.then === 'function') {
            let tok = 0;
            if (kind === 'processSession') {
              tok = nextNetSessionToken++;
              netState.activeSessionTokens.set(tok, Date.now());
              pruneStaleProcessSessions();
            }
            const done = () => {
              if (tok) {
                netState.activeSessionTokens.delete(tok);
                pruneStaleProcessSessions();
              }
            };
            p.then(
              () => {
                done();
                recordGeminiNetSignal(kind, 'fetch-resolve');
              },
              () => {
                done();
              }
            );
          }
          return p;
        };
      }
    } catch {}
    try {
      const xhrProto = typeof XMLHttpRequest === 'function' ? XMLHttpRequest.prototype : null;
      if (xhrProto && typeof xhrProto.open === 'function' && typeof xhrProto.send === 'function') {
        const origOpen = xhrProto.open;
        const origSend = xhrProto.send;
        xhrProto.open = function gacWrappedXhrOpen(method, url) {
          try {
            if (typeof this.__gacDecActive === 'function') {
              this.__gacDecActive();
            }
            this.__gacNetKind = classifyGeminiNetUrl(typeof url === 'string' ? url : String(url || ''));
          } catch {}
          return origOpen.apply(this, arguments);
        };
        xhrProto.send = function gacWrappedXhrSend() {
          const kind = this.__gacNetKind;
          let decActive = null;
          if (kind) {
            let lastProgTs = 0;
            let tok = 0;
            if (kind === 'processSession') {
              if (typeof this.__gacDecActive === 'function') this.__gacDecActive();
              tok = nextNetSessionToken++;
              netState.activeSessionTokens.set(tok, Date.now());
              pruneStaleProcessSessions();
            }
            decActive = () => {
              if (tok) {
                const t = tok;
                tok = 0;
                netState.activeSessionTokens.delete(t);
                pruneStaleProcessSessions();
              }
              if (this.__gacDecActive === decActive) {
                this.__gacDecActive = null;
              }
            };
            this.__gacDecActive = decActive;
            try {
              this.addEventListener('progress', () => {
                const now = Date.now();
                if (tok) netState.activeSessionTokens.set(tok, now);
                if (now - lastProgTs >= 450) {
                  lastProgTs = now;
                  recordGeminiNetSignal(kind, 'xhr-progress');
                }
              });
              this.addEventListener('load', () => {
                decActive();
                recordGeminiNetSignal(kind, 'xhr-load');
              });
              this.addEventListener('loadend', decActive);
              this.addEventListener('error', decActive);
              this.addEventListener('abort', decActive);
              this.addEventListener('timeout', decActive);
            } catch {}
          }
          try {
            return origSend.apply(this, arguments);
          } catch (err) {
            if (decActive) decActive();
            throw err;
          }
        };
      }
    } catch {}
  }

  function startGeminiAutoConfirmMain() {
  // 若同一页面热更新重注入，先卸载旧实例的定时器、锁、事件监听与 Observer，避免双实例并存抖动
  if (window.__geminiAutoConfirm && typeof window.__geminiAutoConfirm.__teardown === 'function') {
    try {
      window.__geminiAutoConfirm.__teardown();
    } catch {}
  }

  const STORAGE_KEY_ENABLED = 'gemini_auto_confirm_enabled';
  const STORAGE_KEY_BLOCK_DANGER = 'gemini_auto_confirm_block_danger_v12';
  const STORAGE_KEY_AUTO_REFRESH = 'gemini_auto_confirm_auto_refresh';
  const STORAGE_KEY_DEFAULT_HIGH_EFFORT = 'gemini_auto_confirm_default_high_effort';
  const STORAGE_KEY_DEFAULT_TASK_MODE = 'gemini_auto_confirm_default_task_mode';
  const STORAGE_KEY_DEFAULT_NEON_MODEL = 'gemini_auto_confirm_default_neon_model_v19';
  const STORAGE_KEY_DEFAULTS_CFG = 'gemini_auto_confirm_defaults_cfg_v113';
  const STORAGE_KEY_DISCOVERED_MODELS = 'gemini_auto_confirm_discovered_models_v113';
  const STORAGE_KEY_AUTO_FOLLOW_BOTTOM = 'gemini_auto_confirm_auto_follow_bottom_v19';
  const STORAGE_KEY_REFRESH_CFG = 'gemini_auto_confirm_refresh_cfg_v12';
  const STORAGE_KEY_NOTIFY_CFG = 'gemini_auto_confirm_notify_cfg';
  const STORAGE_KEY_BADGE_VISIBLE = 'gemini_auto_confirm_badge_visible';
  const STORAGE_KEY_TAB_INDICATOR = 'gemini_auto_confirm_tab_indicator_v13';
  const STORAGE_KEY_TRACE_PANEL_OPEN = 'gemini_auto_confirm_trace_panel_open_v15';
  const STORAGE_KEY_STEP_RECOVERY_CFG = 'gemini_auto_confirm_step_recovery_cfg_v17';
  const SESSION_TRACE_PREFIX = 'gemini_auto_confirm_traces_v15:';
  const SESSION_STEP_RECOVERY_PREFIX = 'gemini_auto_confirm_step_recovery_v17:';
  const STORAGE_KEY_TAB_REGISTRY = 'gemini_auto_confirm_tab_registry_v06';
  const STORAGE_KEY_EVENT_QUEUE = 'gemini_auto_confirm_event_queue_v06';
  const STORAGE_KEY_SIDEBAR_TASKS = 'gemini_auto_confirm_sidebar_tasks_v10';

  const SESSION_TAB_ID_KEY = 'gemini_auto_confirm_tab_id_v06';
  const SESSION_KEY_PREFIX = 'gemini_auto_confirm_watch:';
  const SESSION_CLICKED_PREFIX = 'gemini_auto_confirm_clicked:';
  const LOCK_CLICK_PREFIX = 'gemini_auto_confirm_click_lock:';
  const LOCK_LEADER_PREFIX = 'gemini_auto_confirm_leader:';
  const NOTIFIED_DIGEST_PREFIX = 'gemini_auto_confirm_notified_v06:';
  const BROADCAST_CHANNEL_NAME = 'gemini_auto_confirm_bus_v06';

  // 默认基础开关（v0.7 新增：默认对话选择 High Effort + 默认选择 Task 模式）
  const DEFAULT_ENABLED = true;
  const DEFAULT_TAB_INDICATOR = true;
  const DEFAULT_TRACE_PANEL_OPEN = false;
  const SLEEP_GAP_THRESHOLD_MS = 120000;          // v1.10: 两次采样间隔 > 2 分钟判定为系统睡眠或标签页深度冻结（覆盖 60s 后台强节流）
  const WAKE_RELOAD_GRACE_MS = 8000;              // 睡眠/冻结唤醒后缓冲 8s 再允许自动刷新，防网络未就绪刷出白页
  const DEFAULT_STEP_STALL_TIMEOUT_SEC = 600;     // 单步超过 10 分钟无实质进展触发三段式自愈：刷新 -> 暂停取消 -> 发送 continue
  const MAX_STEP_RECOVERIES_PER_RUN = 3;          // 单次无进展周期内最多连续触发 3 次自愈，防止死循环
  const DEFAULT_BLOCK_DANGER = false; // v1.2 默认完全全自动点击，不拦截任何确认卡片
  const DEFAULT_AUTO_REFRESH = true;
  const DEFAULT_HIGH_EFFORT = true;
  const DEFAULT_TASK_MODE = true;
  const DEFAULT_NEON_MODEL = true;
  const DEFAULT_MODE_CHOICE = 'task';     // 'task' | 'chat' | 'keep'
  const DEFAULT_MODEL_CHOICE = 'neon';    // 'neon' | 'carbon' | 'helium' | 'argon' | 'auto' | 'pro' | 'flash' | 'thinking' | 'keep' | 'id:<modeId>' | 'text:<kw>'
  const DEFAULT_EFFORT_CHOICE = 'high';   // 'high' | 'medium' | 'low' | 'keep'

  const BUILTIN_MODE_OPTIONS = [
    { value: 'task', label: '任务 (Task)', shortLabel: 'Task' },
    { value: 'chat', label: '对话 (Chat)', shortLabel: 'Chat' },
    { value: 'keep', label: '保持默认 (不切)', shortLabel: '默认' },
  ];

  const BUILTIN_MODEL_SPECS = {
    neon: {
      id: 'neon',
      label: 'Neon',
      optionLabel: 'Neon (深入分析)',
      modeId: '797f3d0293f288ad',
      re: /\bNeon\b|更深入的分析/i,
      btnRe: /\bNeon\b/i,
    },
    carbon: {
      id: 'carbon',
      label: 'Carbon',
      optionLabel: 'Carbon (复杂工作)',
      modeId: '95a4c0abcba24364',
      re: /\bCarbon\b|代码和复杂工作|Most complex work/i,
      btnRe: /\bCarbon\b/i,
    },
    helium: {
      id: 'helium',
      label: 'Helium',
      optionLabel: 'Helium (日常快速)',
      modeId: '56fdd199312815e2',
      re: /\b(?:Helium|Hydrogen)\b|日常帮助|Everyday help/i,
      btnRe: /\b(?:Helium|Hydrogen)\b/i,
    },
    argon: {
      id: 'argon',
      label: 'Argon',
      optionLabel: 'Argon (复杂任务)',
      modeId: '',
      re: /\bArgon\b|复杂任务|Complex tasks/i,
      btnRe: /\bArgon\b/i,
    },
    auto: {
      id: 'auto',
      label: 'Auto',
      optionLabel: '自动 / Auto (仅对话)',
      modeId: '1d44b34bcaa1c04d',
      re: /^(?:Auto|自动)(?:\b|\s|$)|根据需求调整/i,
      btnRe: /^(?:Auto|自动)$/i,
      chatOnly: true,
    },
    pro: {
      id: 'pro',
      label: 'Pro',
      optionLabel: 'Pro',
      modeId: '',
      re: /\bPro\b/i,
      btnRe: /\bPro\b/i,
    },
    flash: {
      id: 'flash',
      label: 'Flash',
      optionLabel: 'Flash',
      modeId: '',
      re: /\bFlash\b/i,
      btnRe: /\bFlash\b/i,
    },
    thinking: {
      id: 'thinking',
      label: 'Thinking',
      optionLabel: 'Thinking (思考)',
      modeId: '',
      re: /\bThinking\b/i,
      btnRe: /\bThinking\b/i,
    },
  };

  const BUILTIN_MODEL_ORDER = ['neon', 'carbon', 'helium', 'argon', 'auto', 'pro', 'flash', 'thinking'];

  const BUILTIN_EFFORT_OPTIONS = [
    { value: 'high', label: '高 (High)', shortLabel: '高', metaCode: 2 },
    { value: 'medium', label: '中 (Medium)', shortLabel: '中', metaCode: 4 },
    { value: 'low', label: '低 (Low)', shortLabel: '低', metaCode: 1 },
    { value: 'keep', label: '保持默认 (不切)', shortLabel: '默认', metaCode: 0 },
  ];
  const DEFAULT_AUTO_FOLLOW_BOTTOM = true;
  const DEFAULT_BADGE_VISIBLE = true;

  // 低频防刷屏指数刷新默认参数 (v1.2)：全局最小刷新间隔 120s，常规退避 180s(3m) -> 360s(6m) -> 720s(12m) -> 1440s(24m) -> 1800s(30m)
  const DEFAULT_REFRESH_CFG = {
    minIntervalSec: 120,           // 全局硬性最小刷新间隔 120 秒（2 分钟内绝不重复刷新）
    baseSec: 180,                  // 基础退避起始间隔 180 秒（3 分钟）
    factor: 2,
    maxSec: 1800,
    jitterRatio: 0.15,
    suppressWhileStreamingSec: 45, // 过去 45s 内流式回复仍在增长时不打断刷新
    maxStallRefreshes: 3,          // 连续刷新 3 次且内容哈希零变化视为真卡死，停止无效刷新
  };

  // 低噪通知默认配置（仅在「真正做完」与「真卡死/需人工接管」时边沿触发 1 次，过程绝不乱通知）
  const DEFAULT_NOTIFY_CFG = {
    desktopNotifyOnComplete: true,
    desktopNotifyOnBlock: true,
    defaultIssueId: '', // 留空则自动从当前对话提问或标题中提取 LAB-xxxx
  };

  const LOAD_GRACE_MS = 15000;                    // 页面加载基础水合宽限期 15s
  const MAX_HYDRATION_WAIT_MS = 45000;            // 多 Tab 并发水合最大宽限 45s
  const DONE_STABLE_MS = 35000;                   // 无显式完成底栏时的兜底稳定窗口 35s
  const DONE_STABLE_NO_GOAL_FOOTER_MS = 75000;    // Task 模式多步确认后无任何显式完成标志时的保守兜底窗口 75s
  const DONE_EXPLICIT_FAST_MS = 3500;             // v1.14: 已出现 .response-footer.complete / FollowUp 按钮 / 完成胶囊且 stop=false 时的快速确认窗口 3.5s
  const CONTENT_QUIET_FOR_DONE_MS = 25000;        // 无显式完成标志时最后一条回复至少静止 25s
  const QUIET_WAIT_THRESHOLD_MS = 45000;          // v1.14: 无 stop 按钮且内容静默 >=45s 切换为「🟡 静默等待」，区分真实流式输出
  const POST_CLICK_COOLDOWN_MS = 30000;           // 点击确认按钮后至少 30s 内禁止刷新
  const POST_CLICK_DONE_GUARD_MS = 45000;         // 点击确认按钮后 45s 内严禁判定 COMPLETED（防后台命令执行间隙误报）
  const UNHYDRATED_CONFIRM_FAST_RELOAD_MS = 12000;// v1.15: 后台未水合确认卡占位符持续 12s（前台 22s）仍未渲染按钮即触发水合快刷
  const UNHYDRATED_CONFIRM_VISIBLE_RELOAD_MS = 22000;
  const UNHYDRATED_RELOAD_COOLDOWN_MS = 25000;    // v1.15: 后台 NEEDS_INPUT 确认卡快刷水合冷却缩短至 25s
  const UNHYDRATED_BOOT_FLOOR_MS = 15000;         // v1.15: 页面初始加载 15s 后即可响应未水合确认卡快刷
  const CLICK_LOCK_TTL_MS = 600000;               // v1.10: Action Ledger 已确认态会话锁 TTL 10 分钟，免疫虚拟滚动重建
  const UNKNOWN_LOCK_TTL_MS = 45000;              // v1.11: 重试耗尽后的未知态降级锁 45s（可自愈，避免 Swarm 卡死 10 分钟）
  const INFLIGHT_CLICK_DEBOUNCE_MS = 2600;        // v1.15: 缩短单次点击派发去抖至 2.6s，加快非聚焦/后台二次重试收敛
  const SWARM_CLICK_PACE_MS = 420;                // v1.15: Swarm 多卡顺序派发节拍（前一张置灰/卸载则由 MutationObserver+MessageChannel 0ms 推进下一张）
  const SWARM_VERIFY_POLL_MS = 180;               // v1.15: 单卡确认态轮询间隔 180ms
  const SWARM_VERIFY_DEADLINE_MS = 2400;          // v1.17: 前台单卡确认观测窗口 2.4s
  const SWARM_VERIFY_BG_DEADLINE_MS = 4200;       // v1.17: 后台或多卡 Swarm 并发确认观测窗口 4.2s（防慢 RPC 误触发二次重击与假 unknown）
  const MAX_CONFIRM_RETRIES = 3;                  // v1.11: 按钮仍保持可点时的最大受控重试次数（第 2 次起启用 pointer 回退）
  const LEADER_LEASE_MS = 90000;                  // v1.10: 同会话多 Tab 主节点最大租约 90s
  const LEADER_STALE_PREEMPT_MS = 15000;          // v1.15: 任意活跃/后台 Tab 在原主节点超过 15s 未续租时即可抢占，防止失活主 Tab 卡死后台确认
  const BG_PULSE_INTERVAL_MS = 1500;              // v1.15: 可见 Tab 跨标签页 BroadcastChannel 免节流脉冲周期 1.5s
  const LEDGER_STORAGE_PREFIX = 'gemini_auto_confirm_ledger_v110:';
  const LEDGER_MAX_ENTRIES = 200;
  const LOCK_CONTINUE_PREFIX = 'gemini_auto_confirm_continue_lock_v110:';
  const CONTINUE_IDEMPOTENCY_TTL_MS = 60000;
  const RECOVERY_FAILURE_COOLDOWN_MS = 120000;
  const SCROLL_MAX_MS = 15000;            // 单次前台滚动追踪最大窗口 15s
  const SCROLL_STABLE_MS = 2500;          // 高度与底部位置连续稳定 2.5s 视为滚动到位
  const HEARTBEAT_MS = 10000;             // 10s 低频心跳

  const ALLOW_TEXTS = new Set([
    '允许', '允许一次', '始终允许', '继续', '确认', '运行', '执行', '是', '同意',
    'Allow', 'Allow once', 'Always allow', 'Continue', 'Confirm', 'Run', 'Execute', 'Yes', 'Proceed', 'Approve'
  ]);
  const FORBIDDEN_BTN_RE = /(删除|永久删除|移除|清空|付款|支付|购买|注销|撤销|拒绝|不允许|取消|Delete|Remove|Erase|Pay|Purchase|Deny|Reject|Cancel|Disallow)/i;
  const WELLBEING_DISMISS_TEXTS = new Set(['知道了', 'Got it', 'OK', 'Okay', 'Dismiss', '关闭', '继续']);
  // 精准高危正则 (v1.2)：放行常规临时文件清理 (rm -f /tmp/... 或 rm -rf ./tmp)，仅拦截删根/删家目录/删系统目录、格式化、关机、强推与密钥外泄
  const DANGER_RE = /(?:\brm\s+-[a-zA-Z]*[rR][a-zA-Z]*\s+(?:\/(?:\*|\s|$|etc|usr|var|boot|home|root|mnt|c\b)|~(?:\/|\s|$)|\$HOME(?:\/|\s|$)|C:\\(?:Windows|Users\\[^\\\s]+(?:\s|$|\\\*)))|\b(?:mkfs(?:\.[a-z0-9]+)?|dd\s+if=[^\n]+of=\/dev\/|shutdown|reboot|poweroff|init\s+[06]|git\s+push\s+(?:--force|-f)\b|drop\s+(?:table|database)\b|truncate\s+table\b|Format-Volume)\b|curl\b[^\n]*(?:-d|--data)[^\n]*@(?:~|\/|\$HOME)[^\n]*(?:\.ssh|id_rsa|id_ed25519|\.env|credentials)|chmod\s+-R\s+777\s+\/(?:\s|$))/i;

  // 连点风暴熔断与前台用户活跃保护阈值 (v1.1 新增)
  const CLICK_STORM_WINDOW_MS = 30000;            // 30s 滑动窗口
  const CLICK_STORM_MAX_COUNT = 180;              // v1.12: 放宽并发点击上限以适配高并发 Swarm 爆发，同时于派发侧记账防死循环
  const SUBAGENT_EXPAND_COOLDOWN_MS = 12000;      // v1.12: Swarm 阻塞子智能体行自动展开冷却 12s
  const MAX_CLICKS_PER_RUN = 999999;              // 单次任务不设点击总数上限，全程 100% 自动确认
  const FAST_CONFIRM_POLL_MS = 1200;              // 1.2s 高频主动确认巡检，防止 DOM 漏触发 MutationObserver
  const USER_ACTIVE_MENU_SUPPRESS_MS = 10000;     // 用户最近 10s 有真实输入/点击或聚焦输入框时，禁止自动弹菜单切模式
  const USER_ACTIVE_RELOAD_SUPPRESS_MS = 45000;   // 用户最近 45s 内有真实鼠标/键盘/滚轮动作或选中文本时，禁止自动 reload
  const CONV_PATH_RE = /^\/(?:u\/\d+\/)?app\/[^/?#]+/;
  const APP_ROOT_PATH_RE = /^\/(?:u\/\d+\/)?app\/?$/;
  const ISSUE_KEY_RE = /\b([A-Z]{2,10}-\d{2,6})\b/;

  const handledNodes = new WeakSet();
  const unverifiedClickedFingerprints = new Map(); // fp -> failCount (Layer 2 feedback verification)
  const confirmRetryCounts = new Map();            // v1.11: fp -> retryCount (仅在按钮仍保持可点时递增)
  const confirmRetryTimers = new Map();            // v1.11: fp -> timeoutId
  const confirmVerifyTimers = new Set();           // v1.12: 追踪所有活跃 pollConfirmVerify 定时器以便路由切换/卸载清理
  const confirmClickQueue = [];                    // v1.11: Swarm 多卡顺序派发队列 [{ card, btn, fp, btnSig }]
  const queuedConfirmButtons = new WeakSet();      // v1.11: 已入队待点击的 button 引用
  const cardNodeIds = new WeakMap();               // v1.12: DOM 节点级单调 ID（免疫兄弟卡片卸载导致的序号位移碰撞）
  const btnNodeIds = new WeakMap();                // v1.12: 按钮节点级单调 ID
  const subagentExpandCooldowns = new WeakMap();   // v1.12: remy-subagents-status-row 自动展开冷却时间戳
  let nextLiveNodeId = 1;
  let confirmQueueDraining = false;
  let activeDrainItem = null;                      // v1.12: 当前正在排空验证的卡片项（用于后台节流逃逸）
  let activeDrainStartedAt = 0;
  let drainSeq = 0;                                // v1.17: 单调递增派发序号，彻底隔离跨卡 stale advanceQueue 互踩定时器
  let activeDrainSeq = 0;
  let confirmQueuePaceTimer = null;
  let confirmQueueFollowupTimer = null;
  let routeGeneration = 0;                         // v1.12: 路由/重置代数令牌，阻断跨会话回调污染
  const recentClickTimestamps = [];
  let circuitBreakerTripped = false;
  let circuitBreakerReason = '';
  let lastUserInteractionTs = 0;
  let lastEditorKeyTs = 0;
  const pageBootAt = Date.now();
  let zeroStateEnteredAt = pageBootAt;

  function isOwnUiEventTarget(t) {
    if (!t || typeof t.closest !== 'function') return false;
    return !!t.closest('#gemini-auto-confirm-badge-v06, #gemini-auto-confirm-trace-panel-v15');
  }

  function markUserInteraction() {
    lastUserInteractionTs = Date.now();
  }
  let lastTrustedUserSubmitTs = 0;

  function clearTerminalCompletionLatch(reason = '') {
    if (typeof watchState !== 'undefined' && watchState && watchState.completedLatch) {
      watchState.completedLatch = null;
      saveWatchSession(watchState.pathname || location.pathname, watchState);
      if (reason) {
        console.log('[Gemini Auto-Confirm v1.14] cleared terminal latch:', reason);
      }
    }
  }

  function markEditorTypingIfApplicable(e) {
    if (!e || !e.isTrusted) return;
    if (isOwnUiEventTarget(e.target)) return;
    const t = e.target;
    const inChatInput = !!(t && typeof t.closest === 'function' && (t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.closest('rich-textarea, .text-input-field')));
    if (e.type === 'keydown') {
      const k = e.key || '';
      if (k === 'Enter' && !e.shiftKey && !e.isComposing && inChatInput) {
        lastTrustedUserSubmitTs = Date.now();
        clearTerminalCompletionLatch('user-enter-submit');
      }
      if (k === 'Shift' || k === 'Control' || k === 'Alt' || k === 'Meta' || k === 'Tab' || k === 'Escape') return;
    }
    if (inChatInput) {
      lastEditorKeyTs = Date.now();
    }
  }
  window.addEventListener('keydown', (e) => { if (e && e.isTrusted && !isOwnUiEventTarget(e.target)) markUserInteraction(); markEditorTypingIfApplicable(e); }, { capture: true, passive: true });
  window.addEventListener('input', markEditorTypingIfApplicable, { capture: true, passive: true });
  window.addEventListener('gemini-auto-confirm:reset-latch', () => {
    lastTrustedUserSubmitTs = Date.now();
    clearTerminalCompletionLatch('programmatic-submit');
  });
  window.addEventListener('mousedown', (e) => { if (e && e.isTrusted && !isOwnUiEventTarget(e.target)) markUserInteraction(); }, { capture: true, passive: true });
  window.addEventListener('wheel', (e) => { if (e && e.isTrusted && !isOwnUiEventTarget(e.target)) markUserInteraction(); }, { capture: true, passive: true });
  window.addEventListener('pointerdown', (e) => { if (e && e.isTrusted && !isOwnUiEventTarget(e.target)) markUserInteraction(); }, { capture: true, passive: true });

  // 零状态（/app 新建页）专用输入防打扰：仅在用户已有草稿、刚在输入框按键或选中文本时避让，
  // 不被 Gemini 默认自动聚焦的空 .ql-editor（ql-blank）或点击「发起新对话」本身误拦截
  function isUserTypingInZeroState(windowMs = 2200) {
    if (hasUnsentUserDraft()) return true;
    if (Date.now() - lastEditorKeyTs < windowMs) return true;
    try {
      const sel = window.getSelection();
      if (sel && sel.toString().trim().length > 0) return true;
    } catch {}
    return false;
  }

  function isTabActivelyFocused() {
    if (document.hidden) return false;
    try {
      return typeof document.hasFocus === 'function' ? !!document.hasFocus() : true;
    } catch {
      return true;
    }
  }

  function isUserActivelyTypingOrInteracting(windowMs = USER_ACTIVE_MENU_SUPPRESS_MS) {
    const now = Date.now();
    // v1.15: 后台隐藏标签页下用户绝不可能在当前 Tab 正在键入；彻底消除切换标签页前残留的 DIV.ql-editor activeElement 永久阻塞后台水合/展开/自愈
    if (document.hidden) return false;
    if (now - lastUserInteractionTs < windowMs) return true;
    // 非聚焦可见窗口（如切到其他应用或双屏旁路挂机）：忽略残留 activeElement 与静态选区，仅凭最近真实硬件交互窗口避让
    if (!isTabActivelyFocused()) return false;
    if (typeof stepRecoveryBusy !== 'undefined' && stepRecoveryBusy) return false;

    const activeEl = document.activeElement;
    if (activeEl && !isOwnUiEventTarget(activeEl)) {
      const inChatEditor = !!(
        typeof activeEl.closest === 'function' &&
        activeEl.closest('rich-textarea, .text-input-field')
      );
      if (inChatEditor) {
        // Gemini 页面默认自动聚焦空 .ql-editor.ql-blank；仅当存在未发送草稿或窗口期内真实敲过编辑器按键才视为正在输入
        if (now - lastEditorKeyTs < windowMs || hasUnsentUserDraft()) return true;
      } else if (activeEl.isContentEditable || activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'INPUT') {
        return true;
      }
    }
    try {
      const sel = window.getSelection();
      if (sel && sel.toString().trim().length > 0) return true;
    } catch {}
    return false;
  }

  const inflightClickTimestamps = new Map(); // fp -> lastAttemptTs

  function isForegroundReadingOrActive() {
    // v1.15: 后台隐藏 Tab 绝不判定为前台阅读（防止残留 ql-editor 焦点阻塞后台未水合确认卡快刷）；
    // 可见窗口仅在最近 45s 有真实硬件交互或聚焦态正在草稿输入/选中文本时抑制自动刷新
    if (document.hidden) return false;
    return isUserActivelyTypingOrInteracting(USER_ACTIVE_RELOAD_SUPPRESS_MS);
  }

  // v1.15: MessageChannel 零延迟宏任务通道（完全绕过 Chromium 后台标签页 setTimeout 1s~60s 定时器对齐节流）
  const urgentTaskQueue = [];
  let urgentChannel = null;
  let urgentPortFlushScheduled = false;
  function flushUrgentTasks() {
    urgentPortFlushScheduled = false;
    let guard = 0;
    while (urgentTaskQueue.length > 0 && guard < 64) {
      guard += 1;
      const fn = urgentTaskQueue.shift();
      try {
        if (typeof fn === 'function') fn();
      } catch {}
    }
  }
  try {
    if (typeof MessageChannel === 'function') {
      urgentChannel = new MessageChannel();
      urgentChannel.port1.onmessage = flushUrgentTasks;
    }
  } catch {
    urgentChannel = null;
  }
  function scheduleImmediateTask(fn) {
    if (typeof fn !== 'function') return;
    urgentTaskQueue.push(fn);
    if (urgentPortFlushScheduled) return;
    urgentPortFlushScheduled = true;
    if (urgentChannel) {
      try {
        urgentChannel.port2.postMessage(1);
        return;
      } catch {}
    }
    queueMicrotask(flushUrgentTasks);
  }

  // 将 tabId 持久化在单 Tab 独立的 sessionStorage 中，保证同 Tab 刷新或热重载后仍保持同一 Leader 身份
  function getOrInitTabId() {
    try {
      const existing = sessionStorage.getItem(SESSION_TAB_ID_KEY);
      if (existing && existing.startsWith('tab_')) return existing;
      const created = 'tab_' + pageBootAt.toString(36) + '_' + Math.random().toString(36).slice(2, 8);
      sessionStorage.setItem(SESSION_TAB_ID_KEY, created);
      return created;
    } catch {
      return 'tab_' + pageBootAt.toString(36) + '_' + Math.random().toString(36).slice(2, 8);
    }
  }
  const tabId = getOrInitTabId();

  let bc = null;
  try {
    if (typeof BroadcastChannel === 'function') {
      bc = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
    }
  } catch {}

  function loadBool(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      if (v === '1' || v === 'true') return true;
      if (v === '0' || v === 'false') return false;
    } catch {}
    return fallback;
  }

  function normalizeDefaultModeChoice(val) {
    if (val === true) return 'task';
    if (val === false) return 'keep';
    const s = String(val ?? '').trim().toLowerCase();
    if (s === 'task' || s === 'tasks' || s === '任务') return 'task';
    if (s === 'chat' || s === '对话') return 'chat';
    if (s === 'keep' || s === 'off' || s === 'none' || s === 'default' || s === '保持默认') return 'keep';
    return DEFAULT_MODE_CHOICE;
  }

  function normalizeDefaultModelChoice(val) {
    if (val === true) return 'neon';
    if (val === false) return 'keep';
    const raw = String(val ?? '').trim();
    const lower = raw.toLowerCase();
    if (!lower) return DEFAULT_MODEL_CHOICE;
    if (lower === 'keep' || lower === 'off' || lower === 'none' || lower === 'default' || lower === '保持默认') return 'keep';
    if (lower === 'hydrogen') return 'helium';
    if (lower === '自动') return 'auto';
    if (Object.prototype.hasOwnProperty.call(BUILTIN_MODEL_SPECS, lower)) return lower;
    if (lower.startsWith('id:')) {
      const idPart = raw.slice(3).trim().toLowerCase();
      if (!idPart) return 'keep';
      for (const k of BUILTIN_MODEL_ORDER) {
        if (BUILTIN_MODEL_SPECS[k].modeId && BUILTIN_MODEL_SPECS[k].modeId === idPart) return k;
      }
      return 'id:' + idPart;
    }
    if (lower.startsWith('text:')) {
      const txtPart = raw.slice(5).trim();
      return txtPart ? 'text:' + txtPart.slice(0, 64) : 'keep';
    }
    if (/^[0-9a-f]{16}$/i.test(lower)) {
      for (const k of BUILTIN_MODEL_ORDER) {
        if (BUILTIN_MODEL_SPECS[k].modeId && BUILTIN_MODEL_SPECS[k].modeId === lower) return k;
      }
      return 'id:' + lower;
    }
    return 'text:' + raw.slice(0, 64);
  }

  function normalizeDefaultEffortChoice(val) {
    if (val === true) return 'high';
    if (val === false) return 'keep';
    const s = String(val ?? '').trim().toLowerCase();
    if (s === 'high' || s === '高') return 'high';
    if (s === 'medium' || s === 'mid' || s === '中') return 'medium';
    if (s === 'low' || s === '低') return 'low';
    if (s === 'keep' || s === 'off' || s === 'none' || s === 'default' || s === '保持默认') return 'keep';
    return DEFAULT_EFFORT_CHOICE;
  }

  function sanitizeDefaultsCfg(cfg) {
    return {
      mode: normalizeDefaultModeChoice(cfg?.mode !== undefined ? cfg.mode : DEFAULT_MODE_CHOICE),
      model: normalizeDefaultModelChoice(cfg?.model !== undefined ? cfg.model : DEFAULT_MODEL_CHOICE),
      effort: normalizeDefaultEffortChoice(cfg?.effort !== undefined ? cfg.effort : DEFAULT_EFFORT_CHOICE),
    };
  }

  function loadDefaultsCfg() {
    let base = null;
    try {
      const raw = localStorage.getItem(STORAGE_KEY_DEFAULTS_CFG);
      if (raw) base = sanitizeDefaultsCfg(JSON.parse(raw));
    } catch {}
    if (!base) {
      base = {
        mode: loadBool(STORAGE_KEY_DEFAULT_TASK_MODE, DEFAULT_TASK_MODE) ? 'task' : 'keep',
        model: loadBool(STORAGE_KEY_DEFAULT_NEON_MODEL, DEFAULT_NEON_MODEL) ? 'neon' : 'keep',
        effort: loadBool(STORAGE_KEY_DEFAULT_HIGH_EFFORT, DEFAULT_HIGH_EFFORT) ? 'high' : 'keep',
      };
    }
    // 兼容外部自动化调度器（如 gemini-task-dispatcher）通过写入字面量 'false' 临时禁用自动切模式/模型
    try {
      if (localStorage.getItem(STORAGE_KEY_DEFAULT_TASK_MODE) === 'false') base.mode = 'keep';
      if (localStorage.getItem(STORAGE_KEY_DEFAULT_NEON_MODEL) === 'false') base.model = 'keep';
      if (localStorage.getItem(STORAGE_KEY_DEFAULT_HIGH_EFFORT) === 'false') base.effort = 'keep';
    } catch {}
    return base;
  }

  function persistDefaultsCfg(cfg) {
    const clean = sanitizeDefaultsCfg(cfg);
    try {
      localStorage.setItem(STORAGE_KEY_DEFAULTS_CFG, JSON.stringify(clean));
      localStorage.setItem(STORAGE_KEY_DEFAULT_TASK_MODE, clean.mode === 'task' ? '1' : '0');
      localStorage.setItem(STORAGE_KEY_DEFAULT_NEON_MODEL, clean.model === 'neon' ? '1' : '0');
      localStorage.setItem(STORAGE_KEY_DEFAULT_HIGH_EFFORT, clean.effort === 'high' ? '1' : '0');
    } catch {}
    return clean;
  }

  function loadDiscoveredModels() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_DISCOVERED_MODELS);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((it) => it && typeof it.modeId === 'string' && it.modeId.trim())
        .map((it) => ({
          modeId: it.modeId.trim().toLowerCase(),
          label: String(it.label || it.modeId).trim().slice(0, 48),
          sublabel: String(it.sublabel || '').trim().slice(0, 64),
          seenAt: Number(it.seenAt) || 0,
        }))
        .slice(0, 20);
    } catch {
      return [];
    }
  }

  let discoveredModels = loadDiscoveredModels();

  function formatModelChoiceDisplay(modelChoice) {
    const norm = normalizeDefaultModelChoice(modelChoice);
    if (norm === 'keep') return '默认';
    if (BUILTIN_MODEL_SPECS[norm]) return BUILTIN_MODEL_SPECS[norm].label;
    if (norm.startsWith('id:')) {
      const id = norm.slice(3);
      const hit = discoveredModels.find((m) => m.modeId === id);
      return hit ? hit.label : 'ID:' + id.slice(0, 6);
    }
    if (norm.startsWith('text:')) return norm.slice(5);
    return norm;
  }

  function sanitizeRefreshCfg(cfg) {
    const minIntervalSec = Math.max(60, Math.min(3600, Number(cfg?.minIntervalSec) || DEFAULT_REFRESH_CFG.minIntervalSec));
    const baseSec = Math.max(minIntervalSec, Math.min(3600, Number(cfg?.baseSec) || DEFAULT_REFRESH_CFG.baseSec));
    const factor = Math.max(1.2, Math.min(5, Number(cfg?.factor) || DEFAULT_REFRESH_CFG.factor));
    const maxSec = Math.max(baseSec, Math.min(7200, Number(cfg?.maxSec) || DEFAULT_REFRESH_CFG.maxSec));
    const rawJitter = cfg?.jitterRatio !== undefined ? Number(cfg.jitterRatio) : DEFAULT_REFRESH_CFG.jitterRatio;
    const jitterRatio = Math.max(0, Math.min(0.4, Number.isFinite(rawJitter) ? rawJitter : DEFAULT_REFRESH_CFG.jitterRatio));
    const suppressWhileStreamingSec = Math.max(
      15,
      Math.min(300, Number(cfg?.suppressWhileStreamingSec) || DEFAULT_REFRESH_CFG.suppressWhileStreamingSec)
    );
    const maxStallRefreshes = Math.max(
      1,
      Math.min(10, Number(cfg?.maxStallRefreshes) || DEFAULT_REFRESH_CFG.maxStallRefreshes)
    );
    return { minIntervalSec, baseSec, factor, maxSec, jitterRatio, suppressWhileStreamingSec, maxStallRefreshes };
  }

  function loadRefreshCfg() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_REFRESH_CFG);
      if (raw) return sanitizeRefreshCfg(JSON.parse(raw));
    } catch {}
    return { ...DEFAULT_REFRESH_CFG };
  }

  function sanitizeNotifyCfg(cfg) {
    return {
      desktopNotifyOnComplete:
        cfg?.desktopNotifyOnComplete !== undefined ? !!cfg.desktopNotifyOnComplete : DEFAULT_NOTIFY_CFG.desktopNotifyOnComplete,
      desktopNotifyOnBlock:
        cfg?.desktopNotifyOnBlock !== undefined ? !!cfg.desktopNotifyOnBlock : DEFAULT_NOTIFY_CFG.desktopNotifyOnBlock,
      defaultIssueId: String(cfg?.defaultIssueId || '').trim().toUpperCase(),
    };
  }

  function loadNotifyCfg() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_NOTIFY_CFG);
      if (raw) return sanitizeNotifyCfg(JSON.parse(raw));
    } catch {}
    return { ...DEFAULT_NOTIFY_CFG };
  }

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function getSessionKey(pathname = location.pathname) {
    return SESSION_KEY_PREFIX + pathname;
  }

  function loadWatchSession(pathname = location.pathname) {
    try {
      const raw = sessionStorage.getItem(getSessionKey(pathname));
      if (raw) {
        const p = JSON.parse(raw);
        if (p && typeof p === 'object') {
          return {
            active: !!p.active,
            hadSubstantiveRun: !!p.hadSubstantiveRun,
            statusLabel: p.statusLabel || (p.active ? 'RUNNING' : 'IDLE'),
            completedLatch: p.completedLatch && typeof p.completedLatch === 'object' ? p.completedLatch : null,
            step: Math.max(0, Number(p.step) || 0),
            refreshCount: Math.max(0, Number(p.refreshCount) || 0),
            unchangedRefreshStreak: Math.max(0, Number(p.unchangedRefreshStreak) || 0),
            lastRefreshContentHash: p.lastRefreshContentHash || '',
            lastResponseCount: Math.max(0, Number(p.lastResponseCount) || 0),
            lastPureLength: Math.max(0, Number(p.lastPureLength) || 0),
            lastFastHealReloadTs: Math.max(0, Number(p.lastFastHealReloadTs) || 0),
            totalClickedInRun: Math.max(0, Number(p.totalClickedInRun) || 0),
            runStartedAt: p.runStartedAt || null,
            lastRefreshAt: p.lastRefreshAt || null,
            scrollPending: !!p.scrollPending,
            deferredScrollUntilVisible: !!p.deferredScrollUntilVisible,
          };
        }
      }
    } catch {}
    return {
      active: false,
      hadSubstantiveRun: false,
      statusLabel: 'IDLE',
      completedLatch: null,
      step: 0,
      refreshCount: 0,
      unchangedRefreshStreak: 0,
      lastRefreshContentHash: '',
      lastResponseCount: 0,
      lastPureLength: 0,
      lastFastHealReloadTs: 0,
      totalClickedInRun: 0,
      runStartedAt: null,
      lastRefreshAt: null,
      scrollPending: false,
      deferredScrollUntilVisible: false,
    };
  }

  function saveWatchSession(pathname, data) {
    try {
      sessionStorage.setItem(
        getSessionKey(pathname),
        JSON.stringify({
          active: !!data.active,
          hadSubstantiveRun: !!data.hadSubstantiveRun,
          statusLabel: data.statusLabel || (data.active ? 'RUNNING' : 'IDLE'),
          completedLatch: data.completedLatch || null,
          step: Math.max(0, Number(data.step) || 0),
          refreshCount: Math.max(0, Number(data.refreshCount) || 0),
          unchangedRefreshStreak: Math.max(0, Number(data.unchangedRefreshStreak) || 0),
          lastRefreshContentHash: data.lastRefreshContentHash || '',
          lastResponseCount: Math.max(0, Number(data.lastResponseCount) || 0),
          lastPureLength: Math.max(0, Number(data.lastPureLength) || 0),
          lastFastHealReloadTs: Math.max(0, Number(data.lastFastHealReloadTs) || 0),
          totalClickedInRun: Math.max(0, Number(data.totalClickedInRun) || 0),
          runStartedAt: data.runStartedAt || null,
          lastRefreshAt: data.lastRefreshAt || null,
          scrollPending: !!data.scrollPending,
          deferredScrollUntilVisible: !!data.deferredScrollUntilVisible,
        })
      );
    } catch {}
  }

  function computeDelaySec(step, cfg, applyJitter = true) {
    const minFloor = Math.max(60, Number(cfg?.minIntervalSec) || DEFAULT_REFRESH_CFG.minIntervalSec);
    const raw = cfg.baseSec * Math.pow(cfg.factor, Math.max(0, step));
    const capped = Math.min(cfg.maxSec, raw);
    if (!applyJitter || !cfg.jitterRatio) {
      return Math.max(minFloor, Math.round(capped));
    }
    const delta = capped * cfg.jitterRatio * (Math.random() * 2 - 1);
    return Math.max(minFloor, Math.round(capped + delta));
  }

  let animRescanTimer = null;
  function scheduleAnimationRescan() {
    if (instanceDisposed || animRescanTimer) return;
    animRescanTimer = setTimeout(() => {
      animRescanTimer = null;
      if (!instanceDisposed && state && state.enabled && typeof scheduleScan === 'function') {
        scheduleScan(3);
      }
    }, 260);
  }

  // v1.17: 识别后台 Tab 因 rAF 挂起而滞留 display:none 的 Gemini 流式确认卡 .pending 包装层（绝不放行 .unknown / .collapsed / inert / hidden）
  function isPendingRevealWrapper(el) {
    if (!el || el.nodeType !== 1 || !el.classList || !el.classList.contains('pending')) return false;
    if (el.classList.contains('unknown') || el.classList.contains('collapsed') || el.classList.contains('ng-hide')) return false;
    if (el.hasAttribute('hidden') || el.hasAttribute('inert') || el.getAttribute('aria-hidden') === 'true') return false;
    const tag = (el.tagName || '').toUpperCase();
    if (tag === 'RESPONSE-ELEMENT' || tag === 'ACTION-CARD') return true;
    return el.classList.contains('action-card');
  }

  function isInsidePendingRevealWrapper(el) {
    let cur = el ? el.parentElement : null;
    let depth = 0;
    while (cur && cur !== document.documentElement && depth < 14) {
      if (isPendingRevealWrapper(cur)) {
        try {
          if (getComputedStyle(cur).display === 'none') return true;
        } catch {}
      }
      cur = cur.parentElement;
      depth += 1;
    }
    return false;
  }

  function isElementVisible(el, { allowZeroRectWhenUnfocused = false, allowPendingRevealInBackground = false } = {}) {
    if (!el || !el.isConnected) return false;
    if (typeof el.closest === 'function' && el.closest('[hidden], [aria-hidden="true"], [inert], .ng-hide')) return false;

    const canBypassPendingDisplayNone =
      allowPendingRevealInBackground && (document.hidden || !isTabActivelyFocused());
    let bypassedPendingReveal = false;

    let cur = el;
    let depth = 0;
    while (cur && cur !== document.documentElement && depth < 16) {
      if (cur.nodeType === 1) {
        if (cur.hasAttribute && (cur.hasAttribute('hidden') || cur.hasAttribute('inert') || cur.getAttribute('aria-hidden') === 'true')) return false;
        const st = getComputedStyle(cur);
        if (st.display === 'none') {
          if (depth > 0 && canBypassPendingDisplayNone && isPendingRevealWrapper(cur)) {
            bypassedPendingReveal = true;
          } else {
            return false;
          }
        } else if (
          st.visibility === 'hidden' ||
          (depth === 0 && st.pointerEvents === 'none')
        ) {
          return false;
        }
        if (st.opacity === '0' || st.maxHeight === '0px') {
          try {
            if (typeof cur.getAnimations === 'function' && cur.getAnimations().length > 0) {
              scheduleAnimationRescan();
            }
          } catch {}
          return false;
        }
      }
      const nextParent = cur.parentElement;
      if (nextParent) {
        cur = nextParent;
      } else {
        const root = typeof cur.getRootNode === 'function' ? cur.getRootNode() : null;
        cur = root && root.host ? root.host : null;
      }
      depth += 1;
    }

    // v1.15/v1.17: 在后台隐藏 Tab、非聚焦被遮挡窗口（Windows Native Win Occlusion）、虚拟滚动视口外或 rAF 挂起 .pending 卡片下，
    // 确认按钮虽已挂载，但 getBoundingClientRect() 可能返回 0x0；此时放行确认按钮并在派发前自动适配坐标
    if (!bypassedPendingReveal && !document.hidden && !(allowZeroRectWhenUnfocused && !isTabActivelyFocused())) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
    }
    return true;
  }

  function isConversationPage(pathname = location.pathname) {
    return CONV_PATH_RE.test(pathname);
  }

  function isAppRootPage(pathname = location.pathname) {
    return APP_ROOT_PATH_RE.test(pathname);
  }

  // ==================== 0. 跨 Tab 选主锁与指纹去重 ====================

  function acquireOrCheckLeader(pathname = location.pathname) {
    if (!isConversationPage(pathname)) return true;
    const key = LOCK_LEADER_PREFIX + pathname;
    const now = Date.now();
    const tabFocused = isTabActivelyFocused();
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        const age = now - (Number(parsed?.ts) || 0);
        if (parsed && parsed.tabId && parsed.tabId !== tabId && age < LEADER_LEASE_MS) {
          const canPreemptVisibleOverHidden = !document.hidden && parsed.hidden === true && age > 8000;
          const canPreemptFocusedOverUnfocused = tabFocused && parsed.focused === false && age > 8000;
          const canPreemptStaleLeader = age > LEADER_STALE_PREEMPT_MS;
          if (!canPreemptVisibleOverHidden && !canPreemptFocusedOverUnfocused && !canPreemptStaleLeader) {
            return false;
          }
        }
      }
      localStorage.setItem(key, JSON.stringify({ tabId, ts: now, hidden: !!document.hidden, focused: tabFocused }));
      return true;
    } catch {
      return true;
    }
  }

  function releaseLeaderIfOwned(pathname = currentPath) {
    const key = LOCK_LEADER_PREFIX + pathname;
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.tabId === tabId) localStorage.removeItem(key);
      }
    } catch {}
  }

  // v1.12: Light DOM + 多层 open shadowRoot 全量合并查询（默认 depth=4，覆盖任意 open shadowRoot 宿主）
  function queryAllWithShallowShadow(root, selector, maxDepth = 4) {
    if (!root || typeof root.querySelectorAll !== 'function') return [];
    const seen = new Set();
    const results = [];
    const addMatches = (node) => {
      if (!node || typeof node.querySelectorAll !== 'function') return;
      const list = node.querySelectorAll(selector);
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (!seen.has(item)) {
          seen.add(item);
          results.push(item);
        }
      }
    };
    addMatches(root);
    const walk = (node, depth) => {
      if (depth > maxDepth || !node || typeof node.querySelectorAll !== 'function') return;
      const all = node.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        const el = all[i];
        if (el.shadowRoot) {
          addMatches(el.shadowRoot);
          walk(el.shadowRoot, depth + 1);
        }
      }
    };
    walk(root, 1);
    return results;
  }

  function getStableNodeId(node, map) {
    if (!node || (typeof node !== 'object' && typeof node !== 'function')) return 0;
    let id = map.get(node);
    if (!id) {
      id = nextLiveNodeId++;
      map.set(node, id);
    }
    return id;
  }

  function findClosestAcrossShadow(el, selector) {
    let cur = el;
    let hops = 0;
    while (cur && hops < 12) {
      if (typeof cur.closest === 'function') {
        const found = cur.closest(selector);
        if (found) return found;
      }
      const root = typeof cur.getRootNode === 'function' ? cur.getRootNode() : null;
      cur = root && root.host ? root.host : null;
      hops += 1;
    }
    return null;
  }

  // v1.12: Swarm 卸载免疫指纹（以稳定 DOM 属性或 WeakMap 节点 ID 锚定实例身份，彻底消除 C0 卸载后 C1 序号左移碰撞 10 分钟锁）
  const CARD_ORDINAL_SELECTOR = 'remy-confirmation-card-v2, remy-confirmation-card, tool-confirmation-card, confirmation-card, mcp-consent-card, actuation-consent-card, agentic-confirmation-widget';
  function getCardFingerprint(card, btn, _idxWithinType = 0, btnIdxInCard = 0) {
    const container = card || btn;
    let norm = '';
    try {
      const clone = container.cloneNode(true);
      clone.querySelectorAll('mat-icon, .mat-icon, .google-symbols, svg, mat-progress-spinner, .thinking-dots-animation').forEach((n) => n.remove());
      norm = (clone.innerText || clone.textContent || '')
        .replace(/\b\d+\s*(?:s|ms|秒|分)\b/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
    } catch {
      norm = ((container?.innerText || container?.textContent || '').replace(/\s+/g, ' ').trim());
    }
    const contentSig = norm.length + ':' + hashString(norm);
    const tag = (card?.tagName || 'CARD').toLowerCase();
    const cardDomId =
      (card && card.getAttribute && (
        card.getAttribute('data-card-id') ||
        card.getAttribute('data-request-id') ||
        card.getAttribute('data-tool-call-id') ||
        card.getAttribute('id')
      )) || '';
    const cardInstanceKey = cardDomId ? ('ID:' + cardDomId) : ('N:' + getStableNodeId(card || btn, cardNodeIds));
    const btnInstanceKey = btn ? ('BN:' + getStableNodeId(btn, btnNodeIds)) : ('B:' + btnIdxInCard);
    const btnSig = btn?.getAttribute('data-test-id') || extractCleanButtonText(btn) || btn?.getAttribute('aria-label') || 'btn';
    return location.pathname + '|' + cardInstanceKey + '|' + btnInstanceKey + '|' + tag + '|' + hashString(btnSig) + '|' + contentSig;
  }

  function extractCrossTabConfirmKey(fp) {
    if (!fp || typeof fp !== 'string') return '';
    const parts = fp.split('|');
    // pathname | cardInstanceKey | btnInstanceKey | tag | btnSigHash | contentSig -> 剥离单 Tab WeakMap 节点 ID，保留跨 Tab 稳定内容签名
    if (parts.length >= 6) {
      return 'xtab|' + parts[0] + '|' + parts[3] + '|' + parts[4] + '|' + parts.slice(5).join('|');
    }
    return '';
  }

  // v1.10/v1.15: Action Ledger 状态机（pending / confirmed / unknown，单 Key 会话存储 + 自动 GC + 跨 Tab BroadcastChannel 实时同步）
  const actionLedger = new Map();

  function getLedgerStorageKey(pathname = location.pathname) {
    return LEDGER_STORAGE_PREFIX + pathname;
  }

  function loadLedgerFromStorage(pathname = location.pathname) {
    const now = Date.now();
    try {
      const raw = sessionStorage.getItem(getLedgerStorageKey(pathname));
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        for (const [k, rec] of Object.entries(parsed)) {
          if (rec && Number(rec.expiresAt) > now) {
            actionLedger.set(k, rec);
          }
        }
      }
    } catch {}
  }

  function persistLedgerToStorage(pathname = location.pathname) {
    const now = Date.now();
    const obj = {};
    const valid = [];
    for (const [k, rec] of actionLedger.entries()) {
      if (!rec || Number(rec.expiresAt) <= now) {
        actionLedger.delete(k);
        continue;
      }
      if (k.startsWith(pathname + '|') || !k.includes('|')) {
        valid.push([k, rec]);
      }
    }
    valid.sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
    for (const [k, rec] of valid.slice(0, LEDGER_MAX_ENTRIES)) {
      obj[k] = rec;
    }
    try {
      sessionStorage.setItem(getLedgerStorageKey(pathname), JSON.stringify(obj));
    } catch {}
  }

  function setLedgerEntry(fp, status, ttlMs = CLICK_LOCK_TTL_MS, type = 'confirm_card') {
    const now = Date.now();
    const prev = actionLedger.get(fp);
    const rec = {
      type,
      status, // 'pending' | 'confirmed' | 'unknown'
      attempts: (prev?.attempts || 0) + (status === 'pending' ? 1 : 0),
      updatedAt: now,
      expiresAt: now + ttlMs,
    };
    actionLedger.set(fp, rec);
    const crossKey = status === 'confirmed' ? extractCrossTabConfirmKey(fp) : '';
    if (crossKey) {
      actionLedger.set(crossKey, { ...rec, fromTabId: tabId });
    }
    persistLedgerToStorage(location.pathname);
    try {
      if (typeof bc !== 'undefined' && bc) {
        bc.postMessage({ type: 'LEDGER_UPDATE', tabId, pathname: location.pathname, fp, crossKey, rec });
      }
    } catch {}
    return rec;
  }

  loadLedgerFromStorage(location.pathname);

  function isFingerprintRecentlyClicked(fp) {
    const now = Date.now();
    const rec = actionLedger.get(fp);
    if (rec) {
      if (now < Number(rec.expiresAt || 0)) {
        // 非幂等动作在 pending / confirmed / unknown 任一有效期内均严禁重复派发
        return true;
      }
      actionLedger.delete(fp);
    }
    const crossKey = extractCrossTabConfirmKey(fp);
    if (crossKey) {
      const xRec = actionLedger.get(crossKey);
      if (xRec) {
        if (now < Number(xRec.expiresAt || 0) && xRec.fromTabId && xRec.fromTabId !== tabId) {
          return true;
        }
        if (now >= Number(xRec.expiresAt || 0)) actionLedger.delete(crossKey);
      }
    }
    try {
      const sTs = Number(sessionStorage.getItem(SESSION_CLICKED_PREFIX + fp) || 0);
      if (sTs > 0 && now - sTs < CLICK_LOCK_TTL_MS) return true;
    } catch {}
    return false;
  }

  function markFingerprintClicked(fp) {
    setLedgerEntry(fp, 'confirmed', CLICK_LOCK_TTL_MS, 'confirm_card');
  }

  // ==================== 1. 可配置默认行为控制器：模式 (Task/Chat/Keep) + 模型 (Neon/Carbon/Helium/Argon/Auto/Custom) + 思考等级 (High/Medium/Low/Keep) (v1.13 升级) ====================

  let modeDefaultsBusy = false;
  let modeDefaultsTimer = null;
  let lastSegmentedRowNode = null;
  let autoTaskAppliedForCurrentZeroState = false; // 兼容别名（等价于 autoModeAppliedForCurrentZeroState）
  let autoModeAppliedForCurrentZeroState = false;
  let autoNeonAppliedForCurrentZeroState = false; // 兼容别名（等价于 autoModelAppliedForCurrentZeroState）
  let autoModelAppliedForCurrentZeroState = false;
  let userManuallyChoseChatMode = false;
  let userManuallyChoseMode = false;
  let userManuallyChoseEffort = false;
  let userManuallyChoseModel = false;
  let forceApplyDefaultsOnce = false;
  const effortCheckedPaths = new Set();

  const defaultsState = {
    currentConversationMode: 'UNKNOWN', // 'TASK' | 'CHAT' | 'UNKNOWN'
    detectedEffortText: '',
    detectedEffortLevel: 'unknown',     // 'high' | 'medium' | 'low' | 'unknown'
    detectedModeId: '',
    detectedModelKey: '',
    isHighEffortInChat: false,
    isNeonModelSelected: false,
    isTargetModelSelected: false,
    autoHighEffortCount: 0,
    autoEffortSwitchCount: 0,
    autoTaskModeCount: 0,
    autoChatModeCount: 0,
    autoModeSwitchCount: 0,
    autoNeonModelCount: 0,
    autoModelSwitchCount: 0,
    lastAutoHighEffortAt: null,
    lastAutoEffortAt: null,
    lastAutoTaskModeAt: null,
    lastAutoModeAt: null,
    lastAutoNeonModelAt: null,
    lastAutoModelAt: null,
    lastModelSkipReason: '',
    userManuallyChoseChatMode: false,
    userManuallyChoseMode: false,
    userManuallyChoseEffort: false,
    userManuallyChoseModel: false,
  };

  function decodeBardVeMetadataJson(jslogStr) {
    if (!jslogStr || typeof jslogStr !== 'string') return '';
    const m = jslogStr.match(/BardVeMetadataKey:([A-Za-z0-9+/=_-]+)/);
    if (!m) return '';
    try {
      const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
      const pad = b64.length % 4 === 0 ? b64 : b64 + '='.repeat(4 - (b64.length % 4));
      return atob(pad);
    } catch {
      return '';
    }
  }

  function extractModeIdFromJslog(jslogStr) {
    const raw = decodeBardVeMetadataJson(jslogStr);
    if (!raw) return '';
    const m = raw.match(/"([0-9a-f]{16})"/i);
    return m ? m[1].toLowerCase() : '';
  }

  function extractEffortCodeFromJslog(jslogStr) {
    const raw = decodeBardVeMetadataJson(jslogStr);
    if (!raw) return 0;
    const m = raw.match(/"[0-9a-f]{16}"\s*,\s*(\d+)\s*,\s*\d+/i);
    return m ? Number(m[1]) || 0 : 0;
  }

  function detectEffortLevelFromLabel(modeBtnText, combinedModeLabel) {
    const txt = (modeBtnText || '').trim();
    const comb = (combinedModeLabel || '').trim();
    if (/(?:^|\s|“|"|')(?:Neon|Carbon|Helium|Hydrogen|Argon|Gemini|Pro|Flash|Ultra)?\s*(?:高|High)(?:$|”|"|'|\s)/i.test(comb) || /\bHigh\b|高[”"']?$/i.test(txt)) {
      return 'high';
    }
    if (/(?:^|\s|“|"|')(?:Neon|Carbon|Helium|Hydrogen|Argon|Gemini|Pro|Flash|Ultra)?\s*(?:中|Medium)(?:$|”|"|'|\s)/i.test(comb) || /\bMedium\b|中[”"']?$/i.test(txt)) {
      return 'medium';
    }
    if (/(?:^|\s|“|"|')(?:Neon|Carbon|Helium|Hydrogen|Argon|Gemini|Pro|Flash|Ultra)?\s*(?:低|Low)(?:$|”|"|'|\s)/i.test(comb) || /\bLow\b|低[”"']?$/i.test(txt)) {
      return 'low';
    }
    return 'unknown';
  }

  function detectCanonicalModelKey(modeId, modeBtnText, combinedModeLabel) {
    const id = (modeId || '').toLowerCase();
    if (id) {
      for (const k of BUILTIN_MODEL_ORDER) {
        if (BUILTIN_MODEL_SPECS[k].modeId && BUILTIN_MODEL_SPECS[k].modeId === id) return k;
      }
    }
    const txt = (modeBtnText || '').trim();
    const comb = (combinedModeLabel || '').trim();
    if (/^(?:自动|Auto)$/i.test(txt)) return 'auto';
    for (const k of BUILTIN_MODEL_ORDER) {
      if (k === 'auto') continue;
      if (BUILTIN_MODEL_SPECS[k].btnRe.test(txt) || BUILTIN_MODEL_SPECS[k].btnRe.test(comb)) return k;
    }
    return id ? 'id:' + id : '';
  }

  function doesButtonMatchTargetModel(targetModel, modeId, modeBtnText, combinedModeLabel) {
    const norm = normalizeDefaultModelChoice(targetModel);
    if (norm === 'keep') return true;
    const id = (modeId || '').toLowerCase();
    const txt = (modeBtnText || '').trim();
    const comb = (combinedModeLabel || '').trim();
    if (norm.startsWith('id:')) {
      return id === norm.slice(3);
    }
    if (norm.startsWith('text:')) {
      const kw = norm.slice(5).toLowerCase();
      return !!(kw && (txt.toLowerCase().includes(kw) || comb.toLowerCase().includes(kw) || id === kw));
    }
    const spec = BUILTIN_MODEL_SPECS[norm];
    if (!spec) return false;
    if (spec.modeId && id && id === spec.modeId) return true;
    if (norm === 'auto') return /^(?:自动|Auto)$/i.test(txt);
    return spec.btnRe.test(txt) || spec.btnRe.test(comb);
  }

  function doesMenuItemMatchTargetModel(el, targetModel) {
    if (!el) return false;
    const norm = normalizeDefaultModelChoice(targetModel);
    if (norm === 'keep') return false;
    const id = (el.getAttribute('data-mode-id') || extractModeIdFromJslog(el.getAttribute('jslog') || '') || '').trim().toLowerCase();
    const rawText = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    const titleEl = el.querySelector('.label, .title, [class*="label"]');
    const titleText = titleEl ? (titleEl.textContent || '').replace(/\s+/g, ' ').trim() : rawText;

    if (norm.startsWith('id:')) {
      return id === norm.slice(3);
    }
    if (norm.startsWith('text:')) {
      const kw = norm.slice(5).toLowerCase();
      return !!(kw && (rawText.toLowerCase().includes(kw) || id === kw));
    }
    const spec = BUILTIN_MODEL_SPECS[norm];
    if (!spec) return false;
    if (spec.modeId && id === spec.modeId) return true;
    if (norm === 'auto') {
      return spec.re.test(titleText) || spec.re.test(rawText);
    }
    return spec.re.test(titleText) || spec.re.test(rawText);
  }

  function recordDiscoveredModelsFromMenu(items) {
    if (!Array.isArray(items) || items.length === 0) return;
    let changed = false;
    const now = Date.now();
    const byId = new Map(discoveredModels.map((m) => [m.modeId, m]));
    for (const el of items) {
      if (!el || typeof el.getAttribute !== 'function') continue;
      const modeId = (el.getAttribute('data-mode-id') || '').trim().toLowerCase();
      if (!modeId) continue;
      const lines = (el.innerText || el.textContent || '')
        .split(/\r?\n/)
        .map((s) => s.replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      const lblNode = el.querySelector('.label');
      const subNode = el.querySelector('.sublabel, .description');
      const label = (lblNode?.textContent || lines[0] || modeId).replace(/\s+/g, ' ').trim().slice(0, 48);
      const sublabel = (subNode?.textContent || (lines.length > 1 ? lines.slice(1).join(' · ') : '')).replace(/\s+/g, ' ').trim().slice(0, 64);
      const prev = byId.get(modeId);
      if (!prev || prev.label !== label || prev.sublabel !== sublabel) {
        changed = true;
      }
      byId.set(modeId, { modeId, label, sublabel, seenAt: now });
    }
    if (changed) {
      discoveredModels = Array.from(byId.values()).slice(0, 20);
      try {
        localStorage.setItem(STORAGE_KEY_DISCOVERED_MODELS, JSON.stringify(discoveredModels));
      } catch {}
      if (tracePanelRoot && typeof tracePanelRoot.__refreshModelSelectOptions === 'function') {
        try { tracePanelRoot.__refreshModelSelectOptions(); } catch {}
      }
    }
  }

  function getSegmentedModeButtons() {
    const row =
      document.querySelector('gem-segmented-button-row, .gem-segmented-button-row-channel') ||
      document.querySelector('[role="radiogroup"], [role="tablist"]');
    const segBtns = Array.from(
      document.querySelectorAll(
        'gem-segmented-button button, [role="radiogroup"] button, [role="radiogroup"] [role="radio"], [role="tablist"] [role="tab"]'
      )
    );
    const getLabel = (b) => ((b.innerText || b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '')).replace(/\s+/g, ' ').trim();
    const chatBtn =
      document.querySelector('gem-segmented-button[data-value="0"] button, button[jslog^="370079;"]') ||
      segBtns.find((b) => /^(对话|Chat)$/i.test((b.innerText || b.textContent || '').trim()) || /^(对话|Chat)$/i.test((b.getAttribute('aria-label') || '').trim())) ||
      null;
    const taskBtn =
      document.querySelector('gem-segmented-button[data-value="40"] button, button[jslog^="370080;"]') ||
      segBtns.find((b) => /^(任务|Task|Tasks)$/i.test((b.innerText || b.textContent || '').trim()) || /^(任务|Task|Tasks)$/i.test(getLabel(b))) ||
      null;
    return { row, chatBtn, taskBtn };
  }

  function isSegButtonSelected(btn) {
    if (!btn) return false;
    if (
      btn.getAttribute('aria-pressed') === 'true' ||
      btn.getAttribute('aria-checked') === 'true' ||
      btn.getAttribute('aria-selected') === 'true'
    ) return true;
    const host = btn.closest('gem-segmented-button');
    if (host && host.classList.contains('gem-segmented-button-selected')) return true;
    return false;
  }

  function hasTaskModeConversationIndicators() {
    return !!document.querySelector(
      'computer-use-action-menu, remy-plan-pill, remy-confirmation-card-v2, remy-confirmation-card, remy-goal-status-footer, [data-test-id="remy-vm-command-execution-button"]'
    );
  }

  function getModePickerButton() {
    return (
      document.querySelector('button[data-test-id="bard-mode-menu-button"]') ||
      document.querySelector('bard-mode-switcher button[aria-haspopup="menu"]') ||
      document.querySelector('bard-mode-switcher button.input-area-switch') ||
      document.querySelector('bard-mode-switcher button') ||
      null
    );
  }

  function getTargetDefaultsCfg() {
    if (typeof state !== 'undefined' && state && state.defaultsConfig) {
      return state.defaultsConfig;
    }
    return { mode: DEFAULT_MODE_CHOICE, model: DEFAULT_MODEL_CHOICE, effort: DEFAULT_EFFORT_CHOICE };
  }

  function inspectCurrentModeAndEffort() {
    const { row, chatBtn, taskBtn } = getSegmentedModeButtons();
    const modeBtn = getModePickerButton();
    const modeBtnText = modeBtn ? (modeBtn.innerText || modeBtn.textContent || '').replace(/\s+/g, ' ').trim() : '';
    const modeBtnAria = modeBtn ? (modeBtn.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim() : '';
    const modeBtnJslog = modeBtn ? (modeBtn.getAttribute('jslog') || '') : '';
    const detectedModeId = extractModeIdFromJslog(modeBtnJslog);
    const combinedModeLabel = (modeBtnText + ' ' + modeBtnAria).trim();

    const detectedEffortLevel = detectEffortLevelFromLabel(modeBtnText, combinedModeLabel);
    const isHighEffortLabel = detectedEffortLevel === 'high';
    const isAutoModelSelected = /^(自动|Auto)$/i.test(modeBtnText) || detectedModeId === '1d44b34bcaa1c04d';

    let convMode = 'UNKNOWN';
    if (chatBtn && taskBtn && isElementVisible(taskBtn)) {
      if (isSegButtonSelected(taskBtn)) convMode = 'TASK';
      else if (isSegButtonSelected(chatBtn)) convMode = 'CHAT';
    } else if (hasTaskModeConversationIndicators()) {
      convMode = 'TASK';
    } else if (document.querySelectorAll('user-query, model-response').length > 0) {
      convMode = 'CHAT';
    } else if (modeBtn) {
      convMode = 'CHAT';
    }

    const detectedModelKey = detectCanonicalModelKey(detectedModeId, modeBtnText, combinedModeLabel);
    const isNeonModelSelected = detectedModelKey === 'neon' || /\bNeon\b/i.test(combinedModeLabel);
    const targetCfg = getTargetDefaultsCfg();
    const isTargetModelSelected = doesButtonMatchTargetModel(targetCfg.model, detectedModeId, modeBtnText, combinedModeLabel);

    defaultsState.currentConversationMode = convMode;
    defaultsState.detectedEffortText = modeBtnText;
    defaultsState.detectedEffortLevel = detectedEffortLevel;
    defaultsState.detectedModeId = detectedModeId;
    defaultsState.detectedModelKey = detectedModelKey;
    defaultsState.isNeonModelSelected = isNeonModelSelected;
    defaultsState.isTargetModelSelected = isTargetModelSelected;
    if (convMode === 'CHAT') {
      defaultsState.isHighEffortInChat = isHighEffortLabel;
    }
    defaultsState.userManuallyChoseChatMode = userManuallyChoseChatMode;
    defaultsState.userManuallyChoseMode = userManuallyChoseMode;
    defaultsState.userManuallyChoseEffort = userManuallyChoseEffort;
    defaultsState.userManuallyChoseModel = userManuallyChoseModel;

    return {
      row,
      chatBtn,
      taskBtn,
      modeBtn,
      modeBtnText,
      modeBtnAria,
      detectedModeId,
      detectedModelKey,
      detectedEffortLevel,
      convMode,
      isHighEffortLabel,
      isAutoModelSelected,
      isNeonModelSelected,
      isTargetModelSelected,
      hasZeroStateSeg: !!(chatBtn && taskBtn && (isElementVisible(taskBtn) || isElementVisible(chatBtn))),
    };
  }

  function isOtherMenuOverlayOpen() {
    const plusBtn = document.querySelector('simplified-input-menu button[aria-expanded="true"]');
    if (plusBtn) return true;
    const modeBtn = getModePickerButton();
    const ownControlsId = modeBtn?.getAttribute('aria-controls') || '';
    const overlays = document.querySelectorAll(
      '.cdk-overlay-container [role="menu"], .cdk-overlay-container [role="listbox"], .cdk-overlay-container [role="dialog"], .cdk-overlay-container [role="alertdialog"]'
    );
    for (const ov of overlays) {
      if (!isElementVisible(ov)) continue;
      if (ownControlsId && ov.id === ownControlsId) continue;
      if (ov.querySelector('gem-menu-item[data-mode-id], gem-menu-item[value="thinking_level"], gem-menu-item[jslog^="323336;"]')) continue;
      return true;
    }
    return false;
  }

  function findMatchingEffortRadio(effortRadios, targetEffort) {
    if (!Array.isArray(effortRadios) || effortRadios.length === 0) return null;
    const norm = normalizeDefaultEffortChoice(targetEffort);
    if (norm === 'keep') return null;

    const wantCode = norm === 'high' ? 2 : norm === 'medium' ? 4 : 1;
    const byMeta = effortRadios.find((el) => extractEffortCodeFromJslog(el.getAttribute('jslog') || '') === wantCode);
    if (byMeta) return byMeta;

    const byText = effortRadios.find((el) => {
      const lbl = (el.querySelector('.label')?.textContent || '').trim();
      const sub = (el.querySelector('.sublabel')?.textContent || '').trim();
      const raw = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      if (norm === 'high') {
        return lbl === '高' || /^high$/i.test(lbl) || /超级详尽|thorough|detailed/i.test(sub) || /^(?:高|High)\b/i.test(raw);
      }
      if (norm === 'medium') {
        return lbl === '中' || /^medium$/i.test(lbl) || /深度适中|均衡|moderate|balanced/i.test(sub) || /^(?:中|Medium)\b/i.test(raw);
      }
      if (norm === 'low') {
        return lbl === '低' || /^low$/i.test(lbl) || /快速、高效|快速|简洁|fast|efficient|concise/i.test(sub) || /^(?:低|Low)\b/i.test(raw);
      }
      return false;
    });
    if (byText) return byText;

    if (effortRadios.length >= 3) {
      if (norm === 'low') return effortRadios[0];
      if (norm === 'medium') return effortRadios[1];
      if (norm === 'high') return effortRadios[effortRadios.length - 1];
    }
    return null;
  }

  function applyEffortViaMenu(targetEffort, checkedKeyToRecord, { force = false, onDone = null } = {}) {
    const normEffort = normalizeDefaultEffortChoice(targetEffort);
    if (normEffort === 'keep') {
      if (onDone) onDone(false);
      return;
    }
    const modeBtn = getModePickerButton();
    if (!modeBtn || modeBtn.disabled || modeBtn.getAttribute('aria-disabled') === 'true') {
      if (onDone) onDone(false);
      return;
    }

    const modeBtnText = (modeBtn.innerText || modeBtn.textContent || '').replace(/\s+/g, ' ').trim();
    const combined = (modeBtnText + ' ' + (modeBtn.getAttribute('aria-label') || '')).replace(/\s+/g, ' ').trim();
    const detectedLevel = detectEffortLevelFromLabel(modeBtnText, combined);
    if (detectedLevel === normEffort) {
      if (normEffort === 'high') defaultsState.isHighEffortInChat = true;
      if (checkedKeyToRecord) effortCheckedPaths.add(checkedKeyToRecord);
      if (onDone) onDone(true);
      return;
    }

    const isZeroStateNow = isAppRootPage(location.pathname) && document.querySelectorAll('user-query, model-response').length === 0;
    const typingBlocked = force ? false : (isZeroStateNow ? isUserTypingInZeroState() : isUserActivelyTypingOrInteracting());
    if (modeDefaultsBusy || (!force && (isOtherMenuOverlayOpen() || hasUnsentUserDraft())) || typingBlocked || detectRunningSignals().length > 0) {
      scheduleEnsureDefaults(260);
      if (onDone) onDone(false);
      return;
    }

    modeDefaultsBusy = true;
    let clickedEffort = false;

    try {
      if (modeBtn.getAttribute('aria-expanded') !== 'true') {
        modeBtn.click();
      }
    } catch {
      modeDefaultsBusy = false;
      if (onDone) onDone(false);
      return;
    }

    const queryEffortRadios = () => {
      let radios = Array.from(
        document.querySelectorAll(
          'bard-mode-switcher gem-menu-item[role="menuitemradio"][jslog^="323336;"], .cdk-overlay-container gem-menu-item[role="menuitemradio"][jslog^="323336;"]'
        )
      );
      if (radios.length === 0) {
        radios = Array.from(
          document.querySelectorAll('.cdk-overlay-container [role="menuitemradio"], bard-mode-switcher [role="menuitemradio"]')
        ).filter((el) => !el.hasAttribute('data-mode-id'));
      }
      return radios;
    };

    const finishEffortSelection = (radios) => {
      try {
        const modelItems = Array.from(
          document.querySelectorAll(
            '.cdk-overlay-container gem-menu-item[role="menuitemradio"][data-mode-id], bard-mode-switcher gem-menu-item[role="menuitemradio"][data-mode-id]'
          )
        );
        recordDiscoveredModelsFromMenu(modelItems);

        const targetItem = findMatchingEffortRadio(radios, normEffort);
        if (checkedKeyToRecord) {
          effortCheckedPaths.add(checkedKeyToRecord);
        }
        if (targetItem) {
          const alreadyChecked =
            targetItem.getAttribute('aria-checked') === 'true' || targetItem.classList.contains('selected');
          if (!alreadyChecked) {
            targetItem.click();
            clickedEffort = true;
            defaultsState.autoEffortSwitchCount += 1;
            defaultsState.lastAutoEffortAt = new Date().toISOString();
            if (normEffort === 'high') {
              defaultsState.autoHighEffortCount += 1;
              defaultsState.lastAutoHighEffortAt = defaultsState.lastAutoEffortAt;
            }
            console.log('[Gemini Auto-Confirm v1.13] Auto-selected Effort:', normEffort);
          }
          defaultsState.isHighEffortInChat = normEffort === 'high';
          defaultsState.detectedEffortLevel = normEffort;
        }
      } catch {}

      setTimeout(() => {
        try {
          const btnNow = getModePickerButton();
          if (btnNow && btnNow.getAttribute('aria-expanded') === 'true') {
            btnNow.click();
          }
        } catch {}
        modeDefaultsBusy = false;
        inspectCurrentModeAndEffort();
        renderBadgeText();
        if (onDone) onDone(clickedEffort);
        scheduleEnsureDefaults(90);
      }, 120);
    };

    setTimeout(() => {
      try {
        const tlHeader = document.querySelector(
          '.cdk-overlay-container gem-menu-item[value="thinking_level"], bard-mode-switcher gem-menu-item[value="thinking_level"], gem-menu-item[jslog^="323337;"]'
        );
        if (tlHeader) {
          tlHeader.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, cancelable: true }));
          tlHeader.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true }));
        }
        const immediateRadios = queryEffortRadios();
        if (immediateRadios.length > 0 || !tlHeader) {
          finishEffortSelection(immediateRadios);
        } else {
          setTimeout(() => finishEffortSelection(queryEffortRadios()), 130);
        }
      } catch {
        finishEffortSelection([]);
      }
    }, 220);
  }

  function applyHighEffortViaMenu(checkedKeyToRecord, onDone) {
    return applyEffortViaMenu('high', checkedKeyToRecord, { onDone });
  }

  function applyModelViaMenu(targetModel, { force = false, onDone = null } = {}) {
    const normModel = normalizeDefaultModelChoice(targetModel);
    if (normModel === 'keep') {
      if (onDone) onDone(false);
      return;
    }
    const modeBtn = getModePickerButton();
    if (!modeBtn || modeBtn.disabled || modeBtn.getAttribute('aria-disabled') === 'true') {
      if (onDone) onDone(false);
      return;
    }

    const modeBtnText = (modeBtn.innerText || modeBtn.textContent || '').replace(/\s+/g, ' ').trim();
    const modeBtnAria = (modeBtn.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    const detectedModeId = extractModeIdFromJslog(modeBtn.getAttribute('jslog') || '');
    const combined = (modeBtnText + ' ' + modeBtnAria).trim();
    if (doesButtonMatchTargetModel(normModel, detectedModeId, modeBtnText, combined)) {
      autoModelAppliedForCurrentZeroState = true;
      autoNeonAppliedForCurrentZeroState = true;
      defaultsState.isTargetModelSelected = true;
      if (normModel === 'neon') defaultsState.isNeonModelSelected = true;
      if (onDone) onDone(true);
      return;
    }

    const isZeroStateNow = isAppRootPage(location.pathname) && document.querySelectorAll('user-query, model-response').length === 0;
    const typingBlocked = force ? false : (isZeroStateNow ? isUserTypingInZeroState() : isUserActivelyTypingOrInteracting());
    if (modeDefaultsBusy || (!force && (isOtherMenuOverlayOpen() || hasUnsentUserDraft())) || typingBlocked || detectRunningSignals().length > 0) {
      scheduleEnsureDefaults(260);
      if (onDone) onDone(false);
      return;
    }

    modeDefaultsBusy = true;
    let clickedModel = false;

    try {
      if (modeBtn.getAttribute('aria-expanded') !== 'true') {
        modeBtn.click();
      }
    } catch {
      modeDefaultsBusy = false;
      if (onDone) onDone(false);
      return;
    }

    setTimeout(() => {
      try {
        let modelItems = Array.from(
          document.querySelectorAll(
            '.cdk-overlay-container gem-menu-item[role="menuitemradio"][data-mode-id], bard-mode-switcher gem-menu-item[role="menuitemradio"][data-mode-id]'
          )
        );
        recordDiscoveredModelsFromMenu(modelItems);
        if (modelItems.length === 0) {
          modelItems = Array.from(
            document.querySelectorAll(
              '.cdk-overlay-container [role="menuitemradio"], .cdk-overlay-container .mat-mdc-menu-item, bard-mode-switcher [role="menuitemradio"]'
            )
          ).filter((el) => !String(el.getAttribute('jslog') || '').startsWith('323336;'));
        }

        const matchedItem = modelItems.find(
          (el) =>
            el.getAttribute('aria-disabled') !== 'true' &&
            !el.hasAttribute('disabled') &&
            doesMenuItemMatchTargetModel(el, normModel)
        ) || null;

        if (matchedItem) {
          const alreadyChecked =
            matchedItem.getAttribute('aria-checked') === 'true' || matchedItem.classList.contains('selected');
          if (!alreadyChecked) {
            matchedItem.click();
            clickedModel = true;
            effortCheckedPaths.clear();
            defaultsState.autoModelSwitchCount += 1;
            defaultsState.lastAutoModelAt = new Date().toISOString();
            if (normModel === 'neon') {
              defaultsState.autoNeonModelCount += 1;
              defaultsState.lastAutoNeonModelAt = defaultsState.lastAutoModelAt;
            }
            console.log('[Gemini Auto-Confirm v1.13] Auto-selected Model:', normModel);
          }
          autoModelAppliedForCurrentZeroState = true;
          autoNeonAppliedForCurrentZeroState = true;
          defaultsState.isTargetModelSelected = true;
          defaultsState.lastModelSkipReason = '';
          if (normModel === 'neon') defaultsState.isNeonModelSelected = true;
        } else if (modelItems.length > 0) {
          // 菜单已正常展开但当前模式不含目标模型（例如 Task 模式下无 Auto「自动」选项），锁定本轮避免反复闪烁开菜单
          autoModelAppliedForCurrentZeroState = true;
          autoNeonAppliedForCurrentZeroState = true;
          defaultsState.lastModelSkipReason = 'unavailable_in_current_mode:' + normModel;
        }
      } catch {}

      setTimeout(() => {
        try {
          const btnNow = getModePickerButton();
          if (btnNow && btnNow.getAttribute('aria-expanded') === 'true') {
            btnNow.click();
          }
        } catch {}
        modeDefaultsBusy = false;
        const afterInfo = inspectCurrentModeAndEffort();
        if (afterInfo.isTargetModelSelected) {
          autoModelAppliedForCurrentZeroState = true;
          autoNeonAppliedForCurrentZeroState = true;
        }
        renderBadgeText();
        if (onDone) onDone(clickedModel || afterInfo.isTargetModelSelected);
        scheduleEnsureDefaults(160);
      }, 160);
    }, 260);
  }

  function applyNeonModelViaMenu(onDone) {
    return applyModelViaMenu('neon', { onDone });
  }

  function ensureConversationDefaults() {
    if (!state.enabled && !forceApplyDefaultsOnce) return;
    if (modeDefaultsBusy) {
      scheduleEnsureDefaults(180);
      return;
    }
    if (!isConversationPage(location.pathname) && !isAppRootPage(location.pathname)) return;
    if (detectRunningSignals().length > 0) {
      forceApplyDefaultsOnce = false;
      return;
    }

    const forceNow = forceApplyDefaultsOnce;
    const cfg = getTargetDefaultsCfg();
    const targetMode = cfg.mode;     // 'task' | 'chat' | 'keep'
    const targetModel = cfg.model;   // 'neon' | 'carbon' | 'helium' | 'argon' | 'auto' | ... | 'keep'
    const targetEffort = cfg.effort; // 'high' | 'medium' | 'low' | 'keep'

    const info = inspectCurrentModeAndEffort();

    // 检测是否进入了新的一轮零状态对话（例如点了「发起新对话」导致 <gem-segmented-button-row> 重新挂载）
    if (info.row && info.row !== lastSegmentedRowNode) {
      lastSegmentedRowNode = info.row;
      zeroStateEnteredAt = Date.now();
      autoTaskAppliedForCurrentZeroState = false;
      autoModeAppliedForCurrentZeroState = false;
      autoNeonAppliedForCurrentZeroState = false;
      autoModelAppliedForCurrentZeroState = false;
      userManuallyChoseChatMode = false;
      userManuallyChoseMode = false;
      userManuallyChoseEffort = false;
      userManuallyChoseModel = false;
    } else if (!info.row && lastSegmentedRowNode) {
      lastSegmentedRowNode = null;
    }

    // 场景 A：新建对话零状态（仅限 /app 根路由且页面尚无历史问答，防止存量会话误触）
    const isZeroStatePage = isAppRootPage(location.pathname) && document.querySelectorAll('user-query, model-response').length === 0;
    if (isZeroStatePage) {
      if (!forceNow && isUserTypingInZeroState()) return;

      if (!info.hasZeroStateSeg) {
        // /app 仍在 Angular 水合期，分段按钮尚未挂载：若无需切模式且模型按钮已就绪可先切模型，否则等待水合
        if (
          targetMode === 'keep' &&
          targetModel !== 'keep' &&
          !autoModelAppliedForCurrentZeroState &&
          !userManuallyChoseModel &&
          info.modeBtn &&
          !info.isTargetModelSelected
        ) {
          forceApplyDefaultsOnce = false;
          applyModelViaMenu(targetModel, { force: forceNow });
          return;
        }
        if (Date.now() - zeroStateEnteredAt < 25000) {
          scheduleEnsureDefaults(350);
        }
        return;
      }

      // 1) 优先切换默认模式（'task' -> 任务，'chat' -> 对话，'keep' -> 不改动）
      if (
        targetMode !== 'keep' &&
        !autoModeAppliedForCurrentZeroState &&
        !userManuallyChoseMode
      ) {
        const wantBtn = targetMode === 'task' ? info.taskBtn : info.chatBtn;
        if (wantBtn) {
          if (isSegButtonSelected(wantBtn)) {
            autoModeAppliedForCurrentZeroState = true;
            autoTaskAppliedForCurrentZeroState = true;
          } else if (forceNow || (!hasUnsentUserDraft() && !isOtherMenuOverlayOpen())) {
            const modeBtn = getModePickerButton();
            if (modeBtn && modeBtn.getAttribute('aria-expanded') === 'true') {
              try { modeBtn.click(); } catch {}
            }
            const editorBefore = document.querySelector('rich-textarea .ql-editor, .text-input-field [contenteditable="true"]');
            const hadEmptyEditorFocus = !!(
              editorBefore &&
              (document.activeElement === editorBefore || editorBefore.contains(document.activeElement)) &&
              !hasUnsentUserDraft()
            );
            wantBtn.click();
            setTimeout(() => {
              const latest = getSegmentedModeButtons();
              const latestWantBtn = targetMode === 'task' ? latest.taskBtn : latest.chatBtn;
              if (latestWantBtn && isSegButtonSelected(latestWantBtn)) {
                autoModeAppliedForCurrentZeroState = true;
                autoTaskAppliedForCurrentZeroState = true;
                // 模式切换后模型/思考菜单集合会变化（如 Task 切到 Chat 才出现 Auto 与思考等级），重置后继标志以便下一步立刻同步
                autoModelAppliedForCurrentZeroState = false;
                autoNeonAppliedForCurrentZeroState = false;
                effortCheckedPaths.clear();
                defaultsState.autoModeSwitchCount += 1;
                defaultsState.lastAutoModeAt = new Date().toISOString();
                if (targetMode === 'task') {
                  defaultsState.autoTaskModeCount += 1;
                  defaultsState.lastAutoTaskModeAt = defaultsState.lastAutoModeAt;
                } else {
                  defaultsState.autoChatModeCount += 1;
                }
                console.log('[Gemini Auto-Confirm v1.13] Auto-selected Mode:', targetMode);
                if (hadEmptyEditorFocus && !document.hidden) {
                  try {
                    const editorAfter = document.querySelector('rich-textarea .ql-editor, .text-input-field [contenteditable="true"]');
                    if (editorAfter && !isOtherMenuOverlayOpen()) {
                      editorAfter.focus({ preventScroll: true });
                    }
                  } catch {}
                }
              }
              inspectCurrentModeAndEffort();
              renderBadgeText();
              scheduleEnsureDefaults(180);
            }, 180);
            return;
          }
        }
      }

      // 2) 自动切换默认模型（当当前模式为 Task 且目标模型为仅对话支持的 Auto 时自动跳过防闪烁）
      if (
        targetModel !== 'keep' &&
        !autoModelAppliedForCurrentZeroState &&
        !userManuallyChoseModel
      ) {
        if (info.convMode === 'TASK' && targetModel === 'auto') {
          autoModelAppliedForCurrentZeroState = true;
          autoNeonAppliedForCurrentZeroState = true;
          defaultsState.lastModelSkipReason = 'auto_unavailable_in_task_mode';
        } else if (!info.modeBtn || !info.modeBtnText) {
          if (Date.now() - zeroStateEnteredAt < 20000) {
            scheduleEnsureDefaults(260);
            return;
          }
        } else if (info.isTargetModelSelected) {
          autoModelAppliedForCurrentZeroState = true;
          autoNeonAppliedForCurrentZeroState = true;
        } else {
          applyModelViaMenu(targetModel, { force: forceNow });
          return;
        }
      }

      // 3) 对话模式下应用默认思考等级（高 / 中 / 低）
      if (
        info.convMode === 'CHAT' &&
        targetEffort !== 'keep' &&
        !userManuallyChoseEffort
      ) {
        if (!info.modeBtn || !info.modeBtnText) {
          if (Date.now() - zeroStateEnteredAt < 12000) {
            scheduleEnsureDefaults(180);
            return;
          }
        } else if (info.detectedEffortLevel !== targetEffort && !info.isAutoModelSelected) {
          const zeroStateEffortKey = '__zero_state__:' + targetEffort + ':' + info.modeBtnText;
          if (!effortCheckedPaths.has(zeroStateEffortKey)) {
            forceApplyDefaultsOnce = false;
            applyEffortViaMenu(targetEffort, zeroStateEffortKey, {
              force: forceNow,
              onDone: () => {
                inspectCurrentModeAndEffort();
                renderBadgeText();
              },
            });
            return;
          }
        }
      }
      forceApplyDefaultsOnce = false;
      return;
    }

    // 场景 B：存量会话（/app/<id>）
    // - 当用户在面板手动点「立即应用」或刚修改下拉选项触发 forceNow 时，若当前会话空闲且模型不匹配，立即代切模型
    // - 常规巡检下，仅对存量「对话」模式会话按需同步思考等级，不擅自改动存量会话的模型
    if (!forceNow && isUserActivelyTypingOrInteracting()) return;

    if (
      forceNow &&
      isConversationPage(location.pathname) &&
      targetModel !== 'keep' &&
      !userManuallyChoseModel &&
      info.modeBtn &&
      !info.isTargetModelSelected &&
      !(info.convMode === 'TASK' && targetModel === 'auto')
    ) {
      forceApplyDefaultsOnce = false;
      applyModelViaMenu(targetModel, { force: true });
      return;
    }

    forceApplyDefaultsOnce = false;
    const convEffortKey = location.pathname + ':' + targetEffort;
    if (
      isConversationPage(location.pathname) &&
      info.convMode === 'CHAT' &&
      targetEffort !== 'keep' &&
      !userManuallyChoseEffort &&
      info.detectedEffortLevel !== targetEffort &&
      !info.isAutoModelSelected &&
      info.modeBtn &&
      !effortCheckedPaths.has(convEffortKey)
    ) {
      applyEffortViaMenu(targetEffort, convEffortKey, { force: forceNow });
    }
  }

  function scheduleEnsureDefaults(delayMs = 220) {
    if (modeDefaultsTimer) clearTimeout(modeDefaultsTimer);
    modeDefaultsTimer = setTimeout(() => {
      modeDefaultsTimer = null;
      ensureConversationDefaults();
    }, delayMs);
  }

  // 监听用户的真实手动点击（e.isTrusted === true），尊重用户显式切换模式/模型/思考等级，并在点「发起新对话」时重置
  function onDocumentUserClickCapture(e) {
    if (!e || !e.isTrusted) return;
    const target = e.target;
    if (!target || typeof target.closest !== 'function') return;
    if (isOwnUiEventTarget(target)) return;

    // 0. 用户在当前会话手动点击发送、追问快捷按钮（如 FollowUp「是」）、重新生成/重试按钮 -> 立即解锁完成/异常迟滞锁
    const sendOrFollowUpTrigger = target.closest(
      'input-area-v2 button[jslog^="173899;"], button.send-button, button[aria-label*="发送"], button[aria-label*="Send" i], follow-up button, button.follow-up-button, [jslog^="270376;"], elicitation-chip button, button[aria-label*="重试"], button[aria-label*="Retry" i], button[aria-label*="重新生成"], button[aria-label*="Regenerate" i]'
    );
    if (sendOrFollowUpTrigger) {
      lastTrustedUserSubmitTs = Date.now();
      clearTerminalCompletionLatch('user-click-send-or-followup');
      scheduleScan(2);
    }

    // 1. 用户点击「发起新对话」或左上角 Gemini 徽标 -> 重置新会话状态，使新会话重新应用配置的默认模式+模型+思考等级
    const newChatTrigger = target.closest(
      'gem-nav-list-item[data-test-id="new-chat-button"], a[href="/app"], [data-test-id="side-nav-sparkle-button"]'
    );
    if (newChatTrigger) {
      zeroStateEnteredAt = Date.now();
      autoTaskAppliedForCurrentZeroState = false;
      autoModeAppliedForCurrentZeroState = false;
      autoNeonAppliedForCurrentZeroState = false;
      autoModelAppliedForCurrentZeroState = false;
      userManuallyChoseChatMode = false;
      userManuallyChoseMode = false;
      userManuallyChoseEffort = false;
      userManuallyChoseModel = false;
      effortCheckedPaths.clear();
      scheduleEnsureDefaults(350);
      return;
    }

    // 2. 用户手动点击「对话」或「任务」分段按钮 -> 双向尊重用户手动选择，不再强切回默认模式
    const segBtn = target.closest('gem-segmented-button button, button[jslog^="370079;"], button[jslog^="370080;"]');
    if (segBtn) {
      const jslog = segBtn.getAttribute('jslog') || '';
      const txt = (segBtn.innerText || '').trim();
      const hostVal = segBtn.closest('gem-segmented-button')?.getAttribute('data-value');
      if (jslog.startsWith('370079;') || hostVal === '0' || /^(对话|Chat)$/i.test(txt)) {
        userManuallyChoseMode = true;
        userManuallyChoseChatMode = true;
        autoModeAppliedForCurrentZeroState = true;
        autoTaskAppliedForCurrentZeroState = true;
        defaultsState.userManuallyChoseMode = true;
        defaultsState.userManuallyChoseChatMode = true;
        setTimeout(() => {
          const info = inspectCurrentModeAndEffort();
          const targetEffort = getTargetDefaultsCfg().effort;
          if (targetEffort !== 'keep' && !userManuallyChoseEffort && info.convMode === 'CHAT' && info.detectedEffortLevel !== targetEffort && !info.isAutoModelSelected) {
            applyEffortViaMenu(targetEffort, '__manual_chat__:' + targetEffort + ':' + location.pathname);
          } else {
            renderBadgeText();
          }
        }, 260);
      } else if (jslog.startsWith('370080;') || hostVal === '40' || /^(任务|Task|Tasks)$/i.test(txt)) {
        userManuallyChoseMode = true;
        userManuallyChoseChatMode = false;
        autoModeAppliedForCurrentZeroState = true;
        autoTaskAppliedForCurrentZeroState = true;
        defaultsState.userManuallyChoseMode = true;
        defaultsState.userManuallyChoseChatMode = false;
        setTimeout(() => {
          inspectCurrentModeAndEffort();
          renderBadgeText();
        }, 150);
      }
      return;
    }

    // 3. 用户打开了模型菜单 -> 顺便静默采样缓存当前账号下拉菜单中的全部模型项
    const modeMenuTrigger = target.closest('button[data-test-id="bard-mode-menu-button"], bard-mode-switcher button');
    if (modeMenuTrigger) {
      setTimeout(() => {
        const items = Array.from(
          document.querySelectorAll('.cdk-overlay-container gem-menu-item[role="menuitemradio"][data-mode-id], bard-mode-switcher gem-menu-item[role="menuitemradio"][data-mode-id]')
        );
        recordDiscoveredModelsFromMenu(items);
      }, 260);
      return;
    }

    // 4. 用户手动在模式菜单中点击了某个思考等级选项 -> 标记尊重用户选择
    const effortItem = target.closest('gem-menu-item[role="menuitemradio"][jslog^="323336;"]');
    if (effortItem) {
      userManuallyChoseEffort = true;
      defaultsState.userManuallyChoseEffort = true;
      setTimeout(() => {
        inspectCurrentModeAndEffort();
        renderBadgeText();
      }, 150);
      return;
    }

    // 5. 用户手动切换了模型 -> 缓存模型列表、标记本轮尊重用户模型选择，并在对话模式下按配置补齐思考等级
    const modelItem = target.closest('gem-menu-item[role="menuitemradio"][data-mode-id]');
    if (modelItem) {
      const allMenuModels = Array.from(
        document.querySelectorAll('.cdk-overlay-container gem-menu-item[role="menuitemradio"][data-mode-id], bard-mode-switcher gem-menu-item[role="menuitemradio"][data-mode-id]')
      );
      recordDiscoveredModelsFromMenu(allMenuModels.length > 0 ? allMenuModels : [modelItem]);
      const targetModel = getTargetDefaultsCfg().model;
      userManuallyChoseModel = !doesMenuItemMatchTargetModel(modelItem, targetModel);
      autoModelAppliedForCurrentZeroState = true;
      autoNeonAppliedForCurrentZeroState = true;
      defaultsState.userManuallyChoseModel = userManuallyChoseModel;
      effortCheckedPaths.clear();
      setTimeout(() => {
        const info = inspectCurrentModeAndEffort();
        const targetEffort = getTargetDefaultsCfg().effort;
        if (
          targetEffort !== 'keep' &&
          !userManuallyChoseEffort &&
          info.convMode === 'CHAT' &&
          info.detectedEffortLevel !== targetEffort &&
          !info.isAutoModelSelected
        ) {
          applyEffortViaMenu(targetEffort, '__model_switch__:' + targetEffort + ':' + location.pathname);
        } else {
          renderBadgeText();
        }
      }, 300);
    }
  }

  document.addEventListener('click', onDocumentUserClickCapture, true);

  // ==================== 2. 自动确认与人工接管阻碍检测 ====================

  function collectTextIncludingOpenShadow(root, maxDepth = 3) {
    if (!root) return '';
    const chunks = [];
    const walk = (node, depth) => {
      if (!node || depth > maxDepth) return;
      if (node.textContent) chunks.push(node.textContent);
      if (typeof node.querySelectorAll !== 'function') return;
      const all = node.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        if (all[i].shadowRoot) {
          walk(all[i].shadowRoot, depth + 1);
        }
      }
    };
    walk(root, 0);
    return chunks.join('\n');
  }

  function isBlockedByDangerGuard(card) {
    if (!state.blockDanger) return false;
    const cardText = collectTextIncludingOpenShadow(card, 3) || (card?.textContent || card?.innerText || '');
    return DANGER_RE.test(cardText);
  }

  const REJECT_BTN_RE = /(?:^|\b)(?:deny|reject|cancel|disallow|decline|don't\s+allow|never|close|dismiss)(?:\b|$)|^(?:否|不，谢谢|不用了)$|(?:拒绝|不允许|取消|关闭)/i;
  const NON_CONFIRM_UI_BTN_RE = /(?:^|\b)(?:show\s+more|show\s+less|view\s+more|view\s+less|collapse|expand|copy|details|hide|more\s+options|feedback|learn\s+more)(?:\b|$)|(?:收起文字|展开文字|收起|展开|查看更多|查看更少|显示更多|显示更少|查看详情|隐藏详情|复制|拷贝|更多选项|反馈|了解更多)/i;
  const CONFIRM_ACTION_RE = /(?:^|\b)(?:allow(?:\s+once|\s+all)?|always\s+allow|continue|confirm|run(?:\s+all)?|execute|send|create|update|save|yes|proceed(?:\s+all)?|approve(?:\s+all)?|resume|launch|unblock|start|let'?s\s+go|accept(?:\s+all)?|ok|okay|submit|apply|authorize|connect|retry)(?:\b|$)|^(?:允许|允许一次|始终允许|全部允许|继续|继续执行|确认|全部确认|运行|执行|发送|创建|更新|保存|是|同意|好|开始|连接|授权|批准|全部批准|恢复|放行|提交|重试)$|(?:允许|继续|确认|运行|执行|授权|批准|同意|恢复|放行)/i;

  function extractCleanButtonText(btn) {
    if (!btn) return '';
    try {
      const clone = btn.cloneNode(true);
      clone.querySelectorAll('mat-icon, .mat-icon, .google-symbols, svg, i').forEach((n) => n.remove());
      const cleaned = (clone.innerText || clone.textContent || '').replace(/\s+/g, ' ').trim();
      if (cleaned) return cleaned;
    } catch {}
    return (btn.innerText || btn.textContent || btn.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
  }

  function isExplicitRejectOrCancelButton(btn) {
    if (!btn) return true;
    // v1.11: ARIA 与折叠类防误点：折叠/展开按钮(.body-toggle)与 Split-Button 下拉箭头绝不是确认按钮
    if (btn.hasAttribute('aria-expanded') || btn.hasAttribute('aria-haspopup')) return true;
    if (btn.classList && btn.classList.contains('body-toggle')) return true;
    const jslog = btn.getAttribute('jslog') || '';
    const testId = (btn.getAttribute('data-test-id') || '').toLowerCase();
    if (jslog.startsWith('329111;')) return true;
    if (btn.closest('.confirmation-secondary-button, .secondary-button, .cancel-button, .reject-button')) return true;
    if (/(?:cancel|deny|reject|disallow|decline|close|expand|collapse|copy|menu|dropdown)/.test(testId)) return true;
    const txt = extractCleanButtonText(btn);
    const aria = (btn.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    for (const s of [txt, aria]) {
      if (!s) continue;
      if (FORBIDDEN_BTN_RE.test(s) || REJECT_BTN_RE.test(s) || NON_CONFIRM_UI_BTN_RE.test(s)) return true;
    }
    return false;
  }

  function isSafeConfirmButtonText(btn) {
    if (!btn || isExplicitRejectOrCancelButton(btn)) return false;
    const txt = extractCleanButtonText(btn);
    const aria = (btn.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    if (!txt && !aria) return false;
    return (txt && (ALLOW_TEXTS.has(txt) || CONFIRM_ACTION_RE.test(txt))) || (aria && (ALLOW_TEXTS.has(aria) || CONFIRM_ACTION_RE.test(aria)));
  }

  function isInflightClickCoolingDown(fp) {
    if (!fp) return false;
    const lastAttempt = inflightClickTimestamps.get(fp) || 0;
    return lastAttempt > 0 && Date.now() - lastAttempt < INFLIGHT_CLICK_DEBOUNCE_MS;
  }

  function isClickable(btn, fp, allowAnyNonReject = false, { allowPendingRevealInBackground = false } = {}) {
    if (!btn || handledNodes.has(btn)) return false;
    if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return false;
    if (isExplicitRejectOrCancelButton(btn)) return false;
    if (!isElementVisible(btn, { allowZeroRectWhenUnfocused: true, allowPendingRevealInBackground })) return false;
    if (!allowAnyNonReject && !isSafeConfirmButtonText(btn)) return false;
    if (fp && (activeVerifyPolls.has(fp) || isFingerprintRecentlyClicked(fp) || isInflightClickCoolingDown(fp))) return false;
    return true;
  }

  // v1.12/v1.15/v1.17: 默认单次原生 el.click()；非聚焦或后台 Tab 下同样允许页内无感 scrollIntoView 唤醒虚拟滚动与 content-visibility，
  // 后台/失焦或二次重试派发完整 Pointer+Mouse+Click 序列，并增加序列中途状态守卫防 Angular 在 pointerdown/mousedown 已消费后二次误触
  function dispatchRobustClick(btn, { fallbackPointer = false, scroll = true } = {}) {
    if (!btn || !btn.isConnected) return false;
    if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return false;
    const isBackgroundOrUnfocused = !!document.hidden || !isTabActivelyFocused();
    const inPendingReveal = isInsidePendingRevealWrapper(btn);
    if (scroll) {
      try {
        if (!isUserActivelyTypingOrInteracting(5000)) {
          if (inPendingReveal) {
            performScrollOnce();
          } else if (typeof btn.scrollIntoView === 'function') {
            btn.scrollIntoView({ block: 'center', behavior: 'instant' });
          }
        }
      } catch {}
    }
    try {
      if ((isTabActivelyFocused() || fallbackPointer || document.hidden) && typeof btn.focus === 'function') {
        btn.focus({ preventScroll: true });
      }
    } catch {}
    const isNativeButton = (btn.tagName || '').toUpperCase() === 'BUTTON';
    // 前台聚焦且首击原生按钮走最轻量的 btn.click()；后台/失焦态或重试统一派发完整 Pointer+Mouse+btn.click()（仅触发一次 click）
    if (!fallbackPointer && !isBackgroundOrUnfocused && isNativeButton) {
      btn.click();
      return true;
    }
    const isBtnStillLive = () => !!(btn && btn.isConnected && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true');
    try {
      const rect = typeof btn.getBoundingClientRect === 'function' ? btn.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
      const hasRect = rect.width > 0 && rect.height > 0;
      const coords = {
        clientX: hasRect ? Math.round(rect.left + rect.width / 2) : 1,
        clientY: hasRect ? Math.round(rect.top + rect.height / 2) : 1,
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        button: 0,
      };
      if (typeof PointerEvent === 'function') {
        btn.dispatchEvent(new PointerEvent('pointerdown', { ...coords, pointerId: 1, buttons: 1, isPrimary: true, pointerType: 'mouse' }));
      }
      if (!isBtnStillLive()) return true;
      if (typeof MouseEvent === 'function') {
        btn.dispatchEvent(new MouseEvent('mousedown', { ...coords, buttons: 1, detail: 1 }));
      }
      if (!isBtnStillLive()) return true;
      if (typeof PointerEvent === 'function') {
        btn.dispatchEvent(new PointerEvent('pointerup', { ...coords, pointerId: 1, buttons: 0, isPrimary: true, pointerType: 'mouse' }));
      }
      if (!isBtnStillLive()) return true;
      if (typeof MouseEvent === 'function') {
        btn.dispatchEvent(new MouseEvent('mouseup', { ...coords, buttons: 0, detail: 1 }));
      }
      if (!isBtnStillLive()) return true;
      if (isNativeButton && typeof btn.click === 'function') {
        btn.click();
      } else if (typeof MouseEvent === 'function') {
        btn.dispatchEvent(new MouseEvent('click', { ...coords, buttons: 0, detail: 1 }));
      } else if (typeof btn.click === 'function') {
        btn.click();
      }
      return true;
    } catch {
      if (isBtnStillLive() && typeof btn.click === 'function') {
        btn.click();
        return true;
      }
      return false;
    }
  }

  let lastDangerBlockedCount = 0;

  const SUBAGENT_BLOCKED_TEXT_RE = /(?:需要(?:确认|审批|授权|操作|输入|批准)|等待(?:确认|审批|授权|批准)|已暂停|受阻|needs?\s+(?:approval|confirmation|input|action|attention)|waiting\s+for\s+(?:approval|confirmation|permission)|blocked|action\s+required)/i;
  const SUBAGENT_RUNNING_TEXT_RE = /(?:正在运行|运行中|执行中|处理中|思考中|running|in\s+progress|working|executing)/i;
  const SUBAGENT_DONE_TEXT_RE = /(?:所有子智能体均已完成|已完成|all\s+subagents?\s+(?:completed|done|finished)|completed|finished)/i;

  function parseSubagentsStatusRows(root = document) {
    const rows = queryAllWithShallowShadow(root, 'remy-subagents-status-row', 4);
    let running = 0;
    let blocked = 0;
    let completed = 0;
    const blockedRows = [];
    for (const row of rows) {
      const txt = (row.textContent || row.innerText || '').replace(/\s+/g, ' ').trim();
      const spinners = queryAllWithShallowShadow(row, 'mat-progress-spinner, mat-spinner, mat-progress-bar, .thinking-dots-animation, thinking-dots-animation', 3);
      const hasSpinner = spinners.length > 0;
      const hasCheckIcon = !!queryAllWithShallowShadow(row, '[fonticonname="check_circle"], [fonticon="check_circle"], [data-mat-icon-name="check_circle"]', 3).length;
      const hasWarnIcon = !!queryAllWithShallowShadow(row, '[fonticonname*="warning"], [fonticonname*="error"], [fonticonname*="pause"], [fonticonname*="pending"], [data-mat-icon-name*="warning"], [data-mat-icon-name*="pause"]', 3).length;
      if (SUBAGENT_BLOCKED_TEXT_RE.test(txt) || (hasWarnIcon && !SUBAGENT_DONE_TEXT_RE.test(txt) && !hasCheckIcon)) {
        blocked += 1;
        blockedRows.push(row);
      } else if ((hasCheckIcon || SUBAGENT_DONE_TEXT_RE.test(txt)) && !SUBAGENT_RUNNING_TEXT_RE.test(txt)) {
        completed += 1;
      } else if (hasSpinner || (SUBAGENT_RUNNING_TEXT_RE.test(txt) && !SUBAGENT_DONE_TEXT_RE.test(txt))) {
        running += 1;
      }
    }
    // v1.17: 补充识别非 inert 的阻塞态 .subagent-content 行（用于触发自动展开与状态感知）
    const subItems = queryAllWithShallowShadow(root, '.subagent-content', 4);
    const blockedSubItems = [];
    for (const item of subItems) {
      if (item.closest && item.closest('[inert]')) continue;
      const txt = (item.textContent || item.innerText || '').replace(/\s+/g, ' ').trim();
      const hasWarnIcon = !!queryAllWithShallowShadow(item, '[fonticonname*="warning"], [fonticonname*="error"], [fonticonname*="pause"], [fonticonname*="pending"], [data-mat-icon-name*="warning"], [data-mat-icon-name*="pause"]', 3).length;
      const hasCheckIcon = !!queryAllWithShallowShadow(item, '[fonticonname="check_circle"], [fonticon="check_circle"], [data-mat-icon-name="check_circle"]', 3).length;
      if (SUBAGENT_BLOCKED_TEXT_RE.test(txt) || (hasWarnIcon && !hasCheckIcon && !SUBAGENT_DONE_TEXT_RE.test(txt))) {
        blocked += 1;
        blockedSubItems.push(item);
      }
    }
    return { total: rows.length, running, blocked, completed, rows, blockedRows, blockedSubItems };
  }

  const SUBAGENT_EXPAND_LABEL_RE = /(?:展开|查看|查看详情|审阅|处理|expand|view|review|open|details)/i;

  function tryExpandBlockedSubagentRows() {
    if (!state.enabled || isUserActivelyTypingOrInteracting(3000)) return 0;
    const subInfo = parseSubagentsStatusRows(document);
    const blockedContainers = [...subInfo.blockedRows, ...(subInfo.blockedSubItems || [])];
    if (blockedContainers.length === 0) return 0;
    const now = Date.now();
    let expanded = 0;
    const seenTriggers = new Set();
    for (const row of blockedContainers) {
      // 仅点击明确的折叠展开触发器 ([aria-expanded="false"] 或语义显式为展开/查看的按钮)，绝不盲点任意按钮防止反向折叠或误触
      const collapsedTriggers = queryAllWithShallowShadow(row, 'button[aria-expanded="false"]:not([disabled]), [role="button"][aria-expanded="false"]:not([aria-disabled="true"])', 3);
      const triggers = collapsedTriggers.length > 0
        ? collapsedTriggers
        : queryAllWithShallowShadow(row, 'button:not([disabled]), [role="button"]:not([aria-disabled="true"])', 3).filter((b) => {
            if (b.getAttribute('aria-expanded') === 'true') return false;
            if (isExplicitRejectOrCancelButton(b)) return false;
            const label = (extractCleanButtonText(b) + ' ' + (b.getAttribute('aria-label') || '')).trim();
            return SUBAGENT_EXPAND_LABEL_RE.test(label);
          });
      for (const trigger of triggers) {
        if (!trigger || seenTriggers.has(trigger)) continue;
        seenTriggers.add(trigger);
        const lastTs = subagentExpandCooldowns.get(trigger) || 0;
        if (now - lastTs < SUBAGENT_EXPAND_COOLDOWN_MS) continue;
        if (!isElementVisible(trigger, { allowZeroRectWhenUnfocused: true })) continue;
        subagentExpandCooldowns.set(trigger, now);
        console.log('[Gemini Auto-Confirm v1.17] expanding blocked subagent row to reveal confirmation card');
        try {
          dispatchRobustClick(trigger, { fallbackPointer: false, scroll: !isTabActivelyFocused() });
          expanded += 1;
        } catch {}
      }
    }
    return expanded;
  }

  const CANONICAL_PRIMARY_CONFIRM_TEXT_RE = /^(?:允许|允许一次|确认|继续|继续执行|批准|授权|同意|放行|是|allow|allow\s+once|confirm|continue|approve|proceed|accept|authorize|yes|ok|okay)$/i;
  const ACTION_GROUP_SCOPE_SELECTOR = '.button-row, .button-group, .confirmation-buttons, .action-buttons, .dialog-actions, mat-dialog-actions, confirmation-split-button';

  function scoreConfirmButtonCandidate(btn) {
    let score = 0;
    const jslog = btn.getAttribute('jslog') || '';
    const testId = (btn.getAttribute('data-test-id') || '').toLowerCase();
    const txt = extractCleanButtonText(btn);
    if (jslog.startsWith('329110;')) score += 100;
    if (/(?:confirm|allow|approve|continue|lets-go|action-button)/.test(testId)) score += 60;
    if (btn.closest && btn.closest('confirmation-split-button .confirmation-primary-button')) score += 50;
    if (btn.closest && btn.closest('.primary-button, .confirmation-primary-button')) score += 40;
    if (btn.matches && btn.matches('button.primary-button, button[color="primary"], button.mat-primary, button[mat-flat-button], button.mat-tonal-button')) score += 20;
    if (CANONICAL_PRIMARY_CONFIRM_TEXT_RE.test(txt)) score += 30;
    else if (ALLOW_TEXTS.has(txt)) score += 20;
    if ((btn.tagName || '').toUpperCase() === 'BUTTON') score += 5;
    return score;
  }

  function pickOneButtonPerActionGroup(card, matched) {
    if (matched.length <= 1) return matched;
    const groups = new Map();
    const order = [];
    for (const btn of matched) {
      const scope = findClosestAcrossShadow(btn, ACTION_GROUP_SCOPE_SELECTOR) || card || btn;
      let list = groups.get(scope);
      if (!list) {
        list = [];
        groups.set(scope, list);
        order.push(scope);
      }
      list.push(btn);
    }
    const selected = [];
    for (const scope of order) {
      const list = groups.get(scope);
      if (list.length === 1) {
        selected.push(list[0]);
        continue;
      }
      let best = list[0];
      let bestScore = scoreConfirmButtonCandidate(best);
      for (let i = 1; i < list.length; i++) {
        const s = scoreConfirmButtonCandidate(list[i]);
        if (s > bestScore) {
          best = list[i];
          bestScore = s;
        }
      }
      selected.push(best);
    }
    return selected;
  }

  function collectConfirmButtonsInCard(card, isBroadActionCard) {
    const allBtns = queryAllWithShallowShadow(card, 'button:not([disabled]), [role="button"]:not([aria-disabled="true"])', 4).filter((b) => {
      if (!b || b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
      const tag = (b.tagName || '').toUpperCase();
      if (tag === 'A' || (b.classList && b.classList.contains('traceable-link'))) return false;
      if (/^H[1-6]$/.test(tag) || (b.closest && b.closest('.v2-header, .banner-title'))) return false;
      return !isExplicitRejectOrCancelButton(b);
    });
    if (allBtns.length === 0) return [];

    // v1.12/v1.17: 并集收集全部显式确认按钮（jslog 329110 + split 主按钮 + 安全确认文案），
    // 再按独立 action-group 择一主确认按钮：既支持 Swarm 混合批卡多行逐项确认，又避免同卡「允许一次 + 始终允许」双点冲突
    const matched = [];
    const seen = new Set();
    const addUnique = (list) => {
      for (const b of list) {
        if (b && !seen.has(b)) {
          seen.add(b);
          matched.push(b);
        }
      }
    };

    const byJslog = allBtns.filter((b) => (b.getAttribute('jslog') || '').startsWith('329110;'));
    addUnique(byJslog);

    const bySplitPrimary = allBtns.filter((b) => b.closest('confirmation-split-button .confirmation-primary-button'));
    addUnique(bySplitPrimary);
    if (bySplitPrimary.length === 0) {
      const bySplit = allBtns.filter((b) =>
        b.closest('confirmation-split-button') &&
        b.getAttribute('aria-haspopup') !== 'menu' &&
        !b.hasAttribute('aria-expanded')
      );
      addUnique(bySplit);
    }

    const bySafeText = allBtns.filter((b) => isSafeConfirmButtonText(b));
    addUnique(bySafeText);

    if (matched.length > 0) return pickOneButtonPerActionGroup(card, matched);

    if (!isBroadActionCard) {
      const primaries = queryAllWithShallowShadow(
        card,
        '.primary-button button:not([disabled]), button.primary-button:not([disabled]), button[color="primary"]:not([disabled]), button.mat-primary:not([disabled]), button[mat-flat-button]:not([disabled])',
        4
      ).filter((b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true' && !isExplicitRejectOrCancelButton(b));
      if (primaries.length > 0) return pickOneButtonPerActionGroup(card, primaries);
    }
    return [];
  }

  const DIALOG_SECONDARY_BTN_RE = /(?:^|\b)(?:deny|reject|cancel|disallow|decline|don't\s+allow|never|close|dismiss|stop|skip|not\s+now|later)(?:\b|$)|(?:拒绝|不允许|取消|关闭|停止|跳过|稍后|暂不|以后再说)/i;
  const DIALOG_CONFIRM_CONTEXT_RE = /(?:confirm|allow|approve|permission|authorize|continue|tool|command|execute|subagent|agent|确认|允许|批准|授权|权限|继续|执行|工具|命令|子智能体)/i;

  function findConfirmButtons() {
    try {
      if (sessionStorage.getItem('gemini_auto_confirm_tab_enabled') === '0') {
        lastDangerBlockedCount = 0;
        return [];
      }
    } catch {}
    const candidates = [];
    const dangerBlockedCards = [];
    const seenBtns = new Set();

    const specificCardSelector = 'remy-confirmation-card-v2, remy-confirmation-card, tool-confirmation-card, confirmation-card, gem-banner[data-test-id="consent-card-banner"]';
    const specificCards = queryAllWithShallowShadow(document, specificCardSelector, 4);
    // v1.12/v1.17: 覆盖裸 <action-card> 与 .attachment-container.action-card（排除内部已有专用确认卡或内层 <action-card> 的外层包装，避免重复计险与指纹漂移）
    const broadCards = queryAllWithShallowShadow(document, '.attachment-container.action-card, action-card', 4).filter((card) => {
      if (card.matches && card.matches(specificCardSelector)) return false;
      if (queryAllWithShallowShadow(card, specificCardSelector, 4).length > 0) return false;
      if (
        card.tagName &&
        card.tagName.toUpperCase() !== 'ACTION-CARD' &&
        queryAllWithShallowShadow(card, 'action-card', 3).length > 0
      ) {
        return false;
      }
      return true;
    });

    const scanCardList = (cards, isBroadActionCard) => {
      cards.forEach((card, idx) => {
        if (isBlockedByDangerGuard(card)) {
          dangerBlockedCards.push(card);
          return;
        }
        const matchedBtns = collectConfirmButtonsInCard(card, isBroadActionCard);
        matchedBtns.forEach((btn, bIdx) => {
          if (!btn || seenBtns.has(btn) || btn.disabled || btn.getAttribute('aria-disabled') === 'true' || isExplicitRejectOrCancelButton(btn)) return;
          const fp = getCardFingerprint(card, btn, idx, bIdx);
          const btnSig = btn.getAttribute('data-test-id') || extractCleanButtonText(btn) || btn.getAttribute('aria-label') || 'btn';
          // 宽泛 action-card 强制要求安全确认文案；专用确认卡与 action-card 在后台均允许穿透 rAF 挂起 .pending 包装层
          if (isClickable(btn, fp, !isBroadActionCard, { allowPendingRevealInBackground: true })) {
            seenBtns.add(btn);
            candidates.push({ card, btn, fp, btnSig, inPendingReveal: isInsidePendingRevealWrapper(btn) });
          }
        });
      });
    };

    scanCardList(specificCards, false);
    scanCardList(broadCards, true);

    queryAllWithShallowShadow(document, 'mcp-consent-card button[data-test-id="mcp-consent-card-continue-button"], mcp-consent-card [role="button"][data-test-id="mcp-consent-card-continue-button"]', 4).forEach((btn, idx) => {
      if (seenBtns.has(btn)) return;
      const card = findClosestAcrossShadow(btn, 'mcp-consent-card');
      if (isBlockedByDangerGuard(card)) {
        dangerBlockedCards.push(card);
        return;
      }
      const fp = getCardFingerprint(card, btn, idx, 0);
      const btnSig = btn.getAttribute('data-test-id') || extractCleanButtonText(btn) || 'mcp-continue';
      if (isClickable(btn, fp, true, { allowPendingRevealInBackground: true })) {
        seenBtns.add(btn);
        candidates.push({ card, btn, fp, btnSig, inPendingReveal: isInsidePendingRevealWrapper(btn) });
      }
    });

    queryAllWithShallowShadow(document, 'actuation-consent-card button[data-test-id="lets-go-button"], actuation-consent-card [role="button"][data-test-id="lets-go-button"]', 4).forEach((btn, idx) => {
      if (seenBtns.has(btn)) return;
      const card = findClosestAcrossShadow(btn, 'actuation-consent-card');
      if (isBlockedByDangerGuard(card)) {
        dangerBlockedCards.push(card);
        return;
      }
      const fp = getCardFingerprint(card, btn, idx, 0);
      const btnSig = btn.getAttribute('data-test-id') || extractCleanButtonText(btn) || 'lets-go';
      if (isClickable(btn, fp, true, { allowPendingRevealInBackground: true })) {
        seenBtns.add(btn);
        candidates.push({ card, btn, fp, btnSig, inPendingReveal: isInsidePendingRevealWrapper(btn) });
      }
    });

    queryAllWithShallowShadow(document, 'agentic-confirmation-widget', 4).forEach((card, idx) => {
      const btns = queryAllWithShallowShadow(card, 'button[data-test-id="action-button"], [role="button"][data-test-id="action-button"]', 4);
      if (btns.length === 0) return;
      if (isBlockedByDangerGuard(card)) {
        dangerBlockedCards.push(card);
        return;
      }
      btns.forEach((btn, bIdx) => {
        if (!btn || seenBtns.has(btn) || btn.disabled || btn.getAttribute('aria-disabled') === 'true') return;
        const fp = getCardFingerprint(card, btn, idx, bIdx);
        const btnSig = btn.getAttribute('data-test-id') || extractCleanButtonText(btn) || 'action-button';
        if (isClickable(btn, fp, true, { allowPendingRevealInBackground: true })) {
          seenBtns.add(btn);
          candidates.push({ card, btn, fp, btnSig, inPendingReveal: isInsidePendingRevealWrapper(btn) });
        }
      });
    });

    // v1.12/v1.17: Swarm / Overlay 弹窗确认兜底（跳过内部已含专用确认卡的容器防绕过危险拦截，同组择一主确认按钮）
    const innerKnownCardSelector = specificCardSelector + ', action-card, mcp-consent-card, actuation-consent-card, agentic-confirmation-widget';
    queryAllWithShallowShadow(document, 'mat-dialog-container, [role="dialog"], [role="alertdialog"], .cdk-overlay-pane', 4).forEach((dlg, idx) => {
      if (!dlg || isOwnUiNode(dlg)) return;
      if (dlg.matches && dlg.matches('[role="menu"], [role="listbox"]')) return;
      if (dlg.querySelector('digital-wellbeing-nudge, .digital-wellbeing-nudge-container, [jslog^="301728;"]')) return;
      if (queryAllWithShallowShadow(dlg, innerKnownCardSelector, 4).length > 0) return;
      const dlgText = (dlg.textContent || dlg.innerText || '').replace(/\s+/g, ' ').trim();
      if (/(休息一下|Take a break)/i.test(dlgText)) return;
      const rawBtns = queryAllWithShallowShadow(dlg, 'button:not([disabled]), [role="button"]:not([aria-disabled="true"])', 4).filter(
        (b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true' && isElementVisible(b, { allowZeroRectWhenUnfocused: true }) && !(typeof b.closest === 'function' && b.closest('[role="menu"], [role="listbox"]'))
      );
      if (rawBtns.length === 0) return;
      const hasSecondarySibling = rawBtns.length >= 2 && rawBtns.some((b) => {
        const label = extractCleanButtonText(b) + ' ' + (b.getAttribute('aria-label') || '');
        return (isExplicitRejectOrCancelButton(b) && DIALOG_SECONDARY_BTN_RE.test(label)) || b.hasAttribute('mat-dialog-close');
      });
      const isSingleStrongConfirmDialog = rawBtns.length === 1 && DIALOG_CONFIRM_CONTEXT_RE.test(dlgText) && (
        (rawBtns[0].getAttribute('jslog') || '').startsWith('329110;') ||
        ALLOW_TEXTS.has(extractCleanButtonText(rawBtns[0]))
      );
      if (!hasSecondarySibling && !isSingleStrongConfirmDialog) return;
      if (isBlockedByDangerGuard(dlg)) {
        dangerBlockedCards.push(dlg);
        return;
      }
      const confirmBtns = pickOneButtonPerActionGroup(
        dlg,
        rawBtns.filter((b) => !seenBtns.has(b) && isSafeConfirmButtonText(b))
      );
      confirmBtns.forEach((btn, bIdx) => {
        const fp = getCardFingerprint(dlg, btn, idx, bIdx);
        const btnSig = btn.getAttribute('data-test-id') || extractCleanButtonText(btn) || btn.getAttribute('aria-label') || 'dlg-btn';
        if (isClickable(btn, fp, false)) {
          seenBtns.add(btn);
          candidates.push({ card: dlg, btn, fp, btnSig, inPendingReveal: false });
        }
      });
    });

    lastDangerBlockedCount = dangerBlockedCards.length;
    if (typeof syncDomTelemetryDataset === 'function') syncDomTelemetryDataset();
    return candidates;
  }

  let dismissedNudgeCount = 0;
  let lastDismissedNudgeAt = null;

  function findWellbeingNudgeButtons() {
    const btns = [];
    const seen = new Set();

    // 1. Direct component match: <digital-wellbeing-nudge> or [jslog^="301728;"]
    document.querySelectorAll('digital-wellbeing-nudge, .digital-wellbeing-nudge-container, [jslog^="301728;"]').forEach((nudge) => {
      const btn =
        nudge.querySelector('button.dismiss-button, .digital-wellbeing-nudge-actions button, button[color="primary"], button[mat-button]') ||
        Array.from(nudge.querySelectorAll('button')).find((b) => WELLBEING_DISMISS_TEXTS.has((b.innerText || '').replace(/\s+/g, ' ').trim())) ||
        nudge.querySelector('button:not([disabled])');
      if (btn && !seen.has(btn) && !handledNodes.has(btn) && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true' && isElementVisible(btn)) {
        seen.add(btn);
        btns.push({ container: nudge, btn });
      }
    });

    // 2. Fallback: mat-dialog-container / [role="dialog"] matching "休息一下" / "Take a break" text
    document.querySelectorAll('mat-dialog-container, [role="dialog"], [role="alertdialog"]').forEach((dlg) => {
      const txt = (dlg.innerText || '').replace(/\s+/g, ' ').trim();
      const isWellbeingText =
        (/(休息一下|Take a break)/i.test(txt) && /(聊了好一会儿|AI 助理|而不是真人|chatting with Gemini|AI assistant, not a human)/i.test(txt)) ||
        !!dlg.querySelector('digital-wellbeing-nudge, .digital-wellbeing-nudge-container, [jslog^="301728;"]');
      if (!isWellbeingText) return;
      const btn =
        dlg.querySelector('button.dismiss-button, .digital-wellbeing-nudge-actions button') ||
        Array.from(dlg.querySelectorAll('button')).find((b) => WELLBEING_DISMISS_TEXTS.has((b.innerText || '').replace(/\s+/g, ' ').trim()));
      if (btn && !seen.has(btn) && !handledNodes.has(btn) && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true' && isElementVisible(btn)) {
        seen.add(btn);
        btns.push({ container: dlg, btn });
      }
    });

    return btns;
  }

  function dismissWellbeingNudgesIfPresent() {
    if (!state.enabled) return 0;
    const found = findWellbeingNudgeButtons();
    let count = 0;
    for (const { btn } of found) {
      handledNodes.add(btn);
      dismissedNudgeCount += 1;
      lastDismissedNudgeAt = new Date().toISOString();
      state.dismissedNudgeCount = dismissedNudgeCount;
      state.lastDismissedNudgeAt = lastDismissedNudgeAt;
      count += 1;
      console.log('[Gemini Auto-Confirm v1.2] dismissing digital-wellbeing-nudge (休息一下):', (btn.innerText || '').trim());
      try {
        btn.click();
      } catch {}
    }
    return count;
  }

  function detectHumanTakeoverBlockers() {
    const reasons = [];
    // Angular 自定义组件空壳常驻 DOM，必须同时有实际渲染文本与可点击操作按钮才算真正弹出接管横幅
    const takeoverBanners = document.querySelectorAll('spark-waiting-for-user-banner');
    for (const banner of takeoverBanners) {
      const txt = (banner.innerText || '').trim();
      const actionBtn = banner.querySelector('button:not([disabled])');
      if (txt.length > 0 && actionBtn && isElementVisible(banner) && isElementVisible(actionBtn)) {
        reasons.push('remote-browser-takeover');
        break;
      }
    }
    if (lastDangerBlockedCount > 0) {
      reasons.push('danger-command-blocked');
    }
    if (circuitBreakerTripped) {
      reasons.push('click-storm-circuit-breaker:' + (circuitBreakerReason || 'tripped'));
    }
    return reasons;
  }

  // ==================== 3. 内容指纹追踪（防抖动 + 真完成判定 + 流式活跃抑制刷新） ====================

  let lastObservedContentHash = '';
  let lastContentChangeTs = Date.now();

  function scanSidebarTaskList() {
    const result = {};
    try {
      const oldRaw = localStorage.getItem(STORAGE_KEY_SIDEBAR_TASKS);
      if (oldRaw) {
        const parsed = JSON.parse(oldRaw);
        if (parsed && typeof parsed === 'object') Object.assign(result, parsed);
      }
    } catch {}
    try {
      const links = document.querySelectorAll('a[href*="/app/"]');
      const nowIso = new Date().toISOString();
      for (const a of links) {
        const href = a.getAttribute('href') || '';
        if (/^https?:\/\/(?!gemini\.google\.com\b)/i.test(href) || href.includes('accounts.google.com')) continue;
        const m = href.match(/^(?:https?:\/\/gemini\.google\.com)?\/(?:u\/\d+\/)?app\/([a-zA-Z0-9_-]{8,32})(?:[/?#]|$)/);
        if (!m) continue;
        const hexId = m[1];
        const convId = hexId.startsWith('c_') ? hexId : 'c_' + hexId;
        const pathname = '/app/' + hexId;
        const badge = a.querySelector('remy-goal-status-badge');
        let badgeState = 'NONE';
        if (badge) {
          if (badge.querySelector('.in-progress, .spinning, mat-icon[fonticon="progress_activity"], [gemtooltip*="通话中"], [gemtooltip*="进行中"], [gemtooltip*="In progress"]')) {
            badgeState = 'IN_PROGRESS';
          } else if (badge.querySelector('.needs-input, mat-icon[fonticon="flag"], [gemtooltip*="需要输入"], [gemtooltip*="Needs input"]')) {
            badgeState = 'NEEDS_INPUT';
          } else if (badge.querySelector('.unread, [gemtooltip*="未读"], [gemtooltip*="Unread"]')) {
            badgeState = 'UNREAD_DONE';
          } else {
            badgeState = 'TASK_ITEM';
          }
        }
        const clone = a.cloneNode(true);
        clone.querySelectorAll('remy-goal-status-badge, mat-icon, button').forEach((n) => n.remove());
        const title = (clone.innerText || clone.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
        if (!title) continue;
        result[convId] = {
          convId,
          hexId,
          pathname,
          url: 'https://gemini.google.com' + pathname,
          title,
          badgeState,
          isTask: !!badge || badgeState !== 'NONE',
          updatedAt: nowIso,
        };
      }
      localStorage.setItem(STORAGE_KEY_SIDEBAR_TASKS, JSON.stringify(result));
    } catch {}
    return result;
  }

  function detectSidebarGoalBadgeState(pathname = location.pathname) {
    try {
      let badge = document.querySelector('a[href="' + pathname + '"] remy-goal-status-badge');
      if (!badge) {
        const convId = (pathname.split('/app/')[1] || '').split(/[/?#]/)[0];
        if (convId) {
          const candidates = document.querySelectorAll('a[href*="/app/' + convId + '"]');
          for (const a of candidates) {
            const h = a.getAttribute('href') || '';
            if (h.includes('accounts.google.com')) continue;
            const b = a.querySelector('remy-goal-status-badge');
            if (b) { badge = b; break; }
          }
        }
      }
      if (!badge) return 'NONE';
      if (
        badge.querySelector(
          '.in-progress, .spinning, mat-icon[fonticon="progress_activity"], [gemtooltip*="通话中"], [gemtooltip*="进行中"], [gemtooltip*="In progress"]'
        )
      ) {
        return 'IN_PROGRESS';
      }
      if (
        badge.querySelector(
          '.needs-input, mat-icon[fonticon="flag"], [gemtooltip*="需要输入"], [gemtooltip*="Needs input"]'
        )
      ) {
        return 'NEEDS_INPUT';
      }
      if (badge.querySelector('.unread, [gemtooltip*="未读"], [gemtooltip*="Unread"]')) {
        return 'UNREAD_DONE';
      }
      return 'TASK_ITEM';
    } catch {}
    return 'NONE';
  }

  // ==================== 3.2 跨 Tab 侧边栏状态广播与后台实时完成感知 (v1.6) ====================
  const remoteSidebarState = {
    ts: 0,
    fromVisible: false,
    items: Object.create(null), // convId -> badgeState
  };
  let lastSidebarBroadcastTs = 0;
  let lastSidebarBroadcastDigest = '';
  let sawServerActiveForCurrentConv = false;
  let remoteDoneConfirmStreak = 0;

  function getCurrentConvId(pathname = location.pathname) {
    const hexId = ((pathname.split('/app/')[1] || '').split(/[/?#]/)[0]).trim();
    return hexId ? (hexId.startsWith('c_') ? hexId : 'c_' + hexId) : null;
  }

  function getEffectiveSidebarBadgeState(pathname = location.pathname) {
    const localState = detectSidebarGoalBadgeState(pathname);
    const convId = getCurrentConvId(pathname);
    const now = Date.now();
    // 若当前在后台 Tab 且收到 30s 内由前台可见 Tab 广播的侧边栏快照，优先采信前台最新服务端状态（解决后台 Angular 不重绘痛点）
    if (
      convId &&
      document.hidden &&
      now - remoteSidebarState.ts <= 30000 &&
      Object.prototype.hasOwnProperty.call(remoteSidebarState.items, convId) &&
      (localState === 'NONE' || remoteSidebarState.items[convId] === 'UNREAD_DONE' || remoteSidebarState.fromVisible)
    ) {
      return remoteSidebarState.items[convId];
    }
    return localState;
  }

  function broadcastSidebarSnapshotIfFresh(force = false) {
    if (!bc) return;
    const now = Date.now();
    const minGap = document.hidden ? 8000 : 4000;
    if (!force && now - lastSidebarBroadcastTs < minGap) return;
    try {
      const links = document.querySelectorAll('a[href*="/app/"]');
      if (links.length < 3) return; // 侧边栏折叠时忽略，避免空快照覆盖展开态
      const items = Object.create(null);
      let digestParts = [];
      for (const a of links) {
        const href = a.getAttribute('href') || '';
        if (/^https?:\/\/(?!gemini\.google\.com\b)/i.test(href) || href.includes('accounts.google.com')) continue;
        const m = href.match(/^(?:https?:\/\/gemini\.google\.com)?\/(?:u\/\d+\/)?app\/([a-zA-Z0-9_-]{8,32})(?:[/?#]|$)/);
        if (!m) continue;
        const convId = m[1].startsWith('c_') ? m[1] : 'c_' + m[1];
        const badge = a.querySelector('remy-goal-status-badge');
        let st = 'NONE';
        if (badge) {
          if (badge.querySelector('.in-progress, .spinning, mat-icon[fonticon="progress_activity"], [gemtooltip*="通话中"], [gemtooltip*="进行中"], [gemtooltip*="In progress"]')) {
            st = 'IN_PROGRESS';
          } else if (badge.querySelector('.needs-input, mat-icon[fonticon="flag"], [gemtooltip*="需要输入"], [gemtooltip*="Needs input"]')) {
            st = 'NEEDS_INPUT';
          } else if (badge.querySelector('.unread, [gemtooltip*="未读"], [gemtooltip*="Unread"]')) {
            st = 'UNREAD_DONE';
          } else {
            st = 'TASK_ITEM';
          }
        }
        items[convId] = st;
        if (st !== 'NONE' && st !== 'TASK_ITEM') digestParts.push(convId + ':' + st);
      }
      const digest = digestParts.sort().join('|');
      if (!force && digest === lastSidebarBroadcastDigest && now - lastSidebarBroadcastTs < 12000) return;
      lastSidebarBroadcastTs = now;
      lastSidebarBroadcastDigest = digest;
      bc.postMessage({
        type: 'sidebar-snapshot',
        tabId,
        fromVisible: !document.hidden,
        ts: now,
        items,
      });
    } catch {}
  }

  function detectTopBarPlanPill() {
    try {
      const pill = document.querySelector('top-bar-actions remy-plan-pill, remy-plan-pill');
      if (!pill) return { state: 'NONE', text: '' };
      const text = (pill.innerText || '').replace(/\s+/g, ' ').trim();
      const m = text.match(/(\d+)\s*\/\s*(\d+)\s*(?:步|steps?)/i);
      if (m) {
        const cur = Number(m[1]);
        const total = Number(m[2]);
        if (total > 0 && cur < total) {
          return { state: 'IN_PROGRESS', text, currentStep: cur, totalSteps: total };
        }
        return { state: 'DONE', text, currentStep: cur, totalSteps: total };
      }
      if (/^(完成|已完成|Done|Completed)$/i.test(text)) {
        return { state: 'DONE', text };
      }
      return { state: 'IDLE', text };
    } catch {
      return { state: 'NONE', text: '' };
    }
  }

  function extractPureAnswerFromResponse(lastRespEl) {
    if (!lastRespEl) return '';
    try {
      const msgRoot =
        lastRespEl.querySelector('model-response-content message-content') ||
        lastRespEl.querySelector('message-content') ||
        lastRespEl.querySelector('.markdown-main-panel') ||
        lastRespEl;
      const clone = msgRoot.cloneNode(true);
      const noiseSelectors = [
        'spark-thinking-steps',
        'remy-confirmation-card-v2',
        'remy-confirmation-card',
        'mcp-consent-card',
        'actuation-consent-card',
        'agentic-confirmation-widget',
        'action-card',
        '.attachment-container.action-card',
        'message-actions',
        'response-footer',
        'remy-goal-status-footer',
        'remy-subagents-status-row',
        'follow-up',
        '.follow-up-container',
        '.hotline-card-live-region',
        '.model-response-label-announcer',
        'thinking-dots-animation',
        'chat-loading-animation',
      ].join(', ');
      clone.querySelectorAll(noiseSelectors).forEach((n) => n.remove());
      const raw = (clone.innerText || clone.textContent || '')
        .replace(/(?:您确定要继续执行此操作吗[？?]?|Are you sure you want to continue\??|^Gemini\s*说\s*|^Gemini\s*said\s*)/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
      return raw;
    } catch {
      return '';
    }
  }

  function inspectConversationContent() {
    const chatContainer =
      document.querySelector('infinite-scroller[data-test-id="chat-history-container"]') ||
      document.querySelector('infinite-scroller.chat-history') ||
      document;
    const rawUserQueries = chatContainer.querySelectorAll('user-query');
    const queries = rawUserQueries.length > 0 ? rawUserQueries : chatContainer.querySelectorAll('.user-query-container, [data-test-id*="user-query"]');
    const responses = chatContainer.querySelectorAll('model-response');
    const firstQueryText = queries.length > 0 ? (queries[0].innerText || '').replace(/\s+/g, ' ').trim() : '';
    const lastQueryText = queries.length > 0 ? (queries[queries.length - 1].innerText || '').replace(/\s+/g, ' ').trim() : '';

    let detectedIssue = state.notifyConfig.defaultIssueId || '';
    for (const q of queries) {
      const m = (q.innerText || '').match(ISSUE_KEY_RE);
      if (m) {
        detectedIssue = m[1].toUpperCase();
        break;
      }
    }
    if (!detectedIssue) {
      const titleMatch = (document.title || '').match(ISSUE_KEY_RE);
      if (titleMatch) detectedIssue = titleMatch[1].toUpperCase();
    }

    const sidebarBadgeState = getEffectiveSidebarBadgeState(location.pathname);
    const planPill = detectTopBarPlanPill();
    const hasPendingRequestNode = !!document.querySelector('pending-request, pending-response, .gpi-static-text-loader');

    let lastRespText = '';
    let pureAnswerText = '';
    let hasCompletedFooter = false;
    let hasCompleteResponseFooter = false;
    let hasFollowUpWidget = false;
    let hasActionToolbar = false;
    let hasGoalFooter = false;
    let goalFooterText = '';
    let hasDeliverableChip = false;
    let thinkingIsActive = false;
    let thinkingIsDone = true;
    let thinkingHeaderText = '';
    let hasAnimatedFooter = false;
    let lastAriaBusy = false;
    let confirmCardCount = 0;
    let hasUnhydratedConfirmCard = false;
    let lastRespIsConfirmOnly = false;
    let hasPendingWidgetInsideLast = false;
    let runningSubagentCount = 0;
    let blockedSubagentCount = 0;
    let hasTerminalError = false;
    let terminalErrorKind = '';
    let terminalErrorText = '';

    const TERMINAL_DELAY_BANNER_RE = /(?:Gemini\s+encountered\s+a\s+delay\s+while\s+processing\s+the\s+request|encountered\s+a\s+delay\s+while\s+processing|taking\s+longer\s+than\s+expected|request\s+timed\s+out|took\s+too\s+long\s+to\s+respond|处理请求时遇到延迟|请求(?:处理)?超时|响应超时|等待响应超时)/i;
    const TERMINAL_ERROR_BANNER_RE = /(?:^(?:Sorry,\s*)?Something\s+went\s+wrong(?:\.|!|\s|$)|^(?:Sorry,\s*)?An\s+error\s+occurred(?:\.|!|\s|$)|Unable\s+to\s+process\s+your\s+request|Couldn't\s+complete\s+your\s+request|Could\s+not\s+generate\s+a\s+response|Failed\s+to\s+generate\s+response|Service\s+is\s+currently\s+unavailable|Too\s+many\s+requests|You've\s+reached\s+your\s+limit|^(?:抱歉[，,]\s*)?(?:出错了|出现错误|发生错误|请求出错|无法处理您的请求|生成失败|服务暂时不可用|请求过于频繁|已达到使用上限)(?:[。.!！\s]|$))/i;
    const TERMINAL_INTERRUPTED_BANNER_RE = /(?:^(?:You\s+stopped\s+this\s+response|Response\s+(?:was\s+)?(?:stopped|interrupted))\.?$|^(?:您已停止此回答|已停止生成|回答已中断|响应已中断)[。.!！]?$)/i;

    if (responses.length > 0) {
      const last = responses[responses.length - 1];
      lastRespText = (last.innerText || '').replace(/\s+/g, ' ').trim();
      pureAnswerText = extractPureAnswerFromResponse(last);

      const goalFooterEl = last.querySelector(
        'remy-goal-status-footer[data-test-id="remy-goal-status-footer"], remy-goal-status-footer .status-done, remy-goal-status-footer'
      );
      hasGoalFooter = !!goalFooterEl;
      goalFooterText = goalFooterEl ? (goalFooterEl.innerText || '').replace(/\s+/g, ' ').trim() : '';

      hasCompleteResponseFooter = !!last.querySelector('.response-footer.complete');
      hasFollowUpWidget = !!last.querySelector(
        'follow-up, .follow-up-container, button.follow-up-button, [jslog^="270376;"], elicitation-chip, [data-test-id*="followup"], [data-test-id*="elicitation"]'
      );
      hasActionToolbar = !!last.querySelector('message-actions:not(.hide-action-bar)');

      hasDeliverableChip = !!last.querySelector(
        'immersive-entry-chip, inline-preview, web-preview, [data-test-id*="immersive"], [data-test-id*="canvas"]'
      );

      // v1.12/v1.14: 先解析本轮 Swarm 子智能体状态行（注意忽略子智能体行内的 .thinking-dots-animation 与全局完成底栏互锁）
      const subagentsStatus = parseSubagentsStatusRows(last);
      runningSubagentCount = subagentsStatus.running;
      blockedSubagentCount = subagentsStatus.blocked;
      const hasActiveSubagents = runningSubagentCount > 0 || blockedSubagentCount > 0;

      const ACTIVE_THINKING_TEXT_RE = /(?:正在深入思考|深入思考中|正在思考|思考中|正在推理|正在分析|Deep\s*Think(?:ing)?\s*(?:\.\.\.|…)?$|Thinking\s*(?:\.\.\.|…)|^Thinking$|Reasoning\s*(?:\.\.\.|…))/i;
      const DONE_THINKING_TEXT_RE = /(?:思考完毕|思考完成|显示思路|隐藏思路|Show\s+thinking|Hide\s+thinking|Thought\s+for\s+)/i;

      const allSparkHeaders = Array.from(last.querySelectorAll('spark-thinking-steps .thinking-header, .spark-thinking-container .thinking-header'));
      const allSparkSteps = Array.from(last.querySelectorAll('spark-thinking-steps, .spark-thinking-container'));
      let anySparkActive = false;
      let latestHeaderText = '';

      for (const hdr of allSparkHeaders) {
        const txt = ((hdr.getAttribute('aria-label') || '') + ' ' + (hdr.innerText || '')).replace(/\s+/g, ' ').trim();
        if (txt) latestHeaderText = txt;
        const markedDone = hdr.classList.contains('done') || DONE_THINKING_TEXT_RE.test(txt);
        const saysActive = ACTIVE_THINKING_TEXT_RE.test(txt) && !DONE_THINKING_TEXT_RE.test(txt);
        if (!hasCompleteResponseFooter && (saysActive || (!markedDone && !hasGoalFooter && isElementVisible(hdr)))) {
          anySparkActive = true;
          if (txt) thinkingHeaderText = txt;
        }
      }
      if (!thinkingHeaderText && latestHeaderText) {
        thinkingHeaderText = latestHeaderText;
      }

      // 排除位于 <remy-subagents-status-row> 内部的雪花动画点（子智能体运行态由 runningSubagentCount 单独精确追踪）
      const hasVisibleThinkingDots = !hasCompleteResponseFooter && Array.from(
        last.querySelectorAll('.thinking-dots-animation, thinking-dots-animation')
      ).some((el) => !(typeof el.closest === 'function' && el.closest('remy-subagents-status-row')) && isElementVisible(el));

      let modelThoughtsActive = false;
      const modelThoughtsEls = Array.from(last.querySelectorAll('model-thoughts, [data-test-id*="thought"]'));
      for (const mt of modelThoughtsEls) {
        const mtHeader = mt.querySelector('.thoughts-header-button, .thoughts-header, button, [role="button"]');
        const mtText = ((mtHeader?.getAttribute('aria-label') || '') + ' ' + (mtHeader?.innerText || '')).replace(/\s+/g, ' ').trim();
        const mtSpinner = mt.querySelector('mat-progress-spinner, mat-spinner, mat-progress-bar, .thinking-dots-animation, thinking-dots-animation');
        const mtMarkedDone = !!(hasCompleteResponseFooter || mt.classList.contains('done') || (mtHeader && mtHeader.classList.contains('done')) || DONE_THINKING_TEXT_RE.test(mtText));
        const mtSaysActive = !hasCompleteResponseFooter && ACTIVE_THINKING_TEXT_RE.test(mtText) && !DONE_THINKING_TEXT_RE.test(mtText);
        if (mtSaysActive || (!hasCompleteResponseFooter && mtSpinner && isElementVisible(mtSpinner)) || (!mtMarkedDone && mtText && !DONE_THINKING_TEXT_RE.test(mtText) && /思考|think|reason/i.test(mtText))) {
          modelThoughtsActive = true;
          if (mtText) thinkingHeaderText = mtText;
        }
      }

      if (allSparkSteps.length > 0 || modelThoughtsEls.length > 0 || hasVisibleThinkingDots) {
        thinkingIsActive = anySparkActive || modelThoughtsActive || hasVisibleThinkingDots;
        thinkingIsDone = !thinkingIsActive;
      }

      // v1.14: 修复 .hotline-card-live-region[aria-busy="true"] 等常驻无障碍节点导致假活跃：
      // 1) 移除宽泛兜底 `[aria-busy="true"]`，仅检查 model-response 自身、label-announcer 与 markdown-main-panel
      // 2) 当本轮已挂载 .response-footer.complete / follow-up 快捷按钮 / goal-footer 且无活跃子智能体时，自动降权后台残留动画类
      const rawAnimatedFooter = !!last.querySelector('.response-footer.animated:not(.complete)');
      const rawAriaBusy =
        last.getAttribute('aria-busy') === 'true' ||
        !!last.querySelector('.model-response-label-announcer[aria-busy="true"], .markdown-main-panel[aria-busy="true"]');
      const hasExplicitDoneDom = (hasCompleteResponseFooter || hasFollowUpWidget || hasGoalFooter) && !hasActiveSubagents && !thinkingIsActive;
      hasAnimatedFooter = hasExplicitDoneDom ? false : rawAnimatedFooter;
      lastAriaBusy = hasExplicitDoneDom ? false : rawAriaBusy;

      const confirmCards = queryAllWithShallowShadow(last, CARD_ORDINAL_SELECTOR, 4);
      confirmCardCount = confirmCards.length;

      const unhydratedActionCards = queryAllWithShallowShadow(
        last,
        '.attachment-container.action-card.pending, .attachment-container.action-card, action-card',
        4
      ).filter((el) => queryAllWithShallowShadow(el, 'button, [role="button"]', 3).length === 0);
      const confirmPromptParagraphs = Array.from(
        last.querySelectorAll('p.pending, span.pending, .markdown-main-panel p')
      ).filter((p) => /您确定要继续执行此操作吗|Are you sure you want to continue/i.test(p.textContent || p.innerText || ''));
      // v1.17.2: 仅当确认卡片尚未水合 (confirmCardCount === 0) 时才把残留 p.pending 视为未水合确认卡；
      // 若卡片已水合并在后台被穿透点击（按钮已 disabled），绝不再因后台 rAF 未揭开 p.pending 而误触发快刷重载
      const hasConfirmPromptPendingP = confirmCardCount === 0 && confirmPromptParagraphs.length > 0;
      hasUnhydratedConfirmCard = unhydratedActionCards.length > 0 || hasConfirmPromptPendingP || blockedSubagentCount > 0;

      lastRespIsConfirmOnly = (confirmCardCount > 0 || hasUnhydratedConfirmCard) && pureAnswerText.length < 15 && !hasGoalFooter;

      // v1.14: 识别最后一轮 Gemini 服务端延迟/错误/中断终态文案（排除代码块/长文/Monaco 编辑器内引用防误报）
      const hasRichMarkdownStructure = !!last.querySelector('message-content pre, message-content code, message-content table, message-content ul, message-content ol, message-content h1, message-content h2, message-content h3, .monaco-editor');
      const explicitErrorEl = last.querySelector('[data-test-id*="error-message"], .error-message, mat-error, gem-error-banner');
      const candidateErrText = (pureAnswerText || (explicitErrorEl ? explicitErrorEl.innerText || '' : '') || (!hasRichMarkdownStructure && lastRespText.length <= 220 ? lastRespText : '')).replace(/\s+/g, ' ').trim();
      if (
        !hasDeliverableChip &&
        !hasActiveSubagents &&
        !lastRespIsConfirmOnly &&
        (explicitErrorEl || (!hasRichMarkdownStructure && candidateErrText.length > 0 && candidateErrText.length <= 240))
      ) {
        if (TERMINAL_DELAY_BANNER_RE.test(candidateErrText)) {
          hasTerminalError = true;
          terminalErrorKind = 'DELAY';
          terminalErrorText = candidateErrText.slice(0, 140);
        } else if (TERMINAL_INTERRUPTED_BANNER_RE.test(candidateErrText)) {
          hasTerminalError = true;
          terminalErrorKind = 'INTERRUPTED';
          terminalErrorText = candidateErrText.slice(0, 140);
        } else if (TERMINAL_ERROR_BANNER_RE.test(candidateErrText)) {
          hasTerminalError = true;
          terminalErrorKind = 'ERROR';
          terminalErrorText = candidateErrText.slice(0, 140);
        }
      }

      const pendingBtn = findConfirmButtons()[0]?.btn || null;
      const activeSpinner =
        !hasGoalFooter && !hasCompleteResponseFooter
          ? last.querySelector('chat-loading-animation, mat-progress-bar, mat-spinner, mat-progress-spinner')
          : null;
      hasPendingWidgetInsideLast = !!(
        pendingBtn ||
        hasUnhydratedConfirmCard ||
        hasActiveSubagents ||
        thinkingIsActive ||
        hasAnimatedFooter ||
        lastAriaBusy ||
        (activeSpinner && isElementVisible(activeSpinner) && (activeSpinner.children.length > 0 || (activeSpinner.shadowRoot && activeSpinner.shadowRoot.children.length > 0)))
      );

      hasCompletedFooter =
        (hasCompleteResponseFooter || hasFollowUpWidget || hasGoalFooter || hasActionToolbar) &&
        !hasTerminalError &&
        !hasAnimatedFooter &&
        !thinkingIsActive &&
        !lastAriaBusy &&
        !lastRespIsConfirmOnly &&
        !hasUnhydratedConfirmCard &&
        !hasActiveSubagents;
    }

    // v1.14: contentHash 仅锚定语义正文长度与纯正文哈希（不拼入 lastRespText 尾部动态相对时间，消除每 60s 刷新 msSinceContentChange 的假活跃）
    const contentHash =
      responses.length +
      ':' +
      queries.length +
      ':' +
      pureAnswerText.length +
      ':' +
      confirmCardCount +
      ':' +
      runningSubagentCount +
      ':' +
      (hasGoalFooter || hasCompleteResponseFooter || hasFollowUpWidget ? 'F1' : 'F0') +
      ':' +
      (hasTerminalError ? 'E1' : 'E0') +
      ':' +
      hashString(pureAnswerText.slice(0, 320) + '|' + pureAnswerText.slice(-320));

    if (contentHash !== lastObservedContentHash) {
      lastObservedContentHash = contentHash;
      lastContentChangeTs = Date.now();
    }

    const preferredSnippet = pureAnswerText.length >= 10 ? pureAnswerText : lastRespText;

    return {
      queryCount: queries.length,
      responseCount: responses.length,
      firstQueryText: firstQueryText.slice(0, 140),
      lastQueryText: lastQueryText.slice(0, 140),
      lastRespSnippet: preferredSnippet.slice(0, 500),
      lastRespLength: lastRespText.length,
      pureAnswerSnippet: pureAnswerText.slice(0, 500),
      pureAnswerLength: pureAnswerText.length,
      contentHash,
      hasCompletedFooter,
      hasCompleteResponseFooter,
      hasFollowUpWidget,
      hasActionToolbar,
      hasGoalFooter,
      goalFooterText: goalFooterText.slice(0, 120),
      hasDeliverableChip,
      thinkingIsActive,
      thinkingIsDone,
      thinkingHeaderText: thinkingHeaderText.slice(0, 120),
      hasAnimatedFooter,
      lastAriaBusy,
      confirmCardCount,
      hasUnhydratedConfirmCard,
      lastRespIsConfirmOnly,
      hasPendingRequestNode,
      runningSubagentCount,
      blockedSubagentCount,
      hasActiveSubagents: runningSubagentCount > 0 || blockedSubagentCount > 0,
      hasTerminalError,
      terminalErrorKind,
      terminalErrorText,
      sidebarBadgeState,
      planPillState: planPill.state,
      planPillText: planPill.text,
      hasPendingWidgetInsideLast,
      detectedIssue,
      msSinceContentChange: Date.now() - lastContentChangeTs,
    };
  }

  function isConversationHydrated() {
    if (document.readyState !== 'complete') return false;
    return document.querySelectorAll('model-response, user-query, infinite-scroller[data-test-id="chat-history-container"]').length > 0;
  }

  function isSidebarWaitingForToolConfirm(snap) {
    if (!snap || snap.sidebarBadgeState !== 'NEEDS_INPUT') return false;
    if (snap.hasGoalFooter) return false;
    // v1.9 若本地 DOM 明确正在深入思考且无待确认/未水合卡片，说明已点过确认进入思考，忽略后台未及时重绘的陈旧 NEEDS_INPUT 侧栏标记
    if (snap.thinkingIsActive && !snap.hasUnhydratedConfirmCard && !snap.lastRespIsConfirmOnly && findConfirmButtons().length === 0) {
      return false;
    }
    return !!(
      snap.hasUnhydratedConfirmCard ||
      snap.lastRespIsConfirmOnly ||
      snap.hasPendingRequestNode ||
      snap.hasAnimatedFooter ||
      snap.pureAnswerLength < 20
    );
  }

  function hasExplicitFinalizedDomMarkers(snap) {
    if (!snap || snap.responseCount === 0 || snap.hasTerminalError) return false;
    if (snap.queryCount > snap.responseCount) return false;
    if (snap.hasPendingRequestNode || snap.thinkingIsActive || snap.hasActiveSubagents) return false;
    if (snap.hasUnhydratedConfirmCard || snap.lastRespIsConfirmOnly) return false;
    if (snap.planPillState === 'IN_PROGRESS') return false;
    const hasSubstantiveBody = snap.pureAnswerLength >= 20 || snap.hasDeliverableChip || snap.hasGoalFooter;
    if (!hasSubstantiveBody) return false;
    if (snap.confirmCardCount > 0 && !snap.hasGoalFooter && !snap.hasFollowUpWidget && snap.pureAnswerLength < 120) {
      return false;
    }
    return !!(
      snap.hasGoalFooter ||
      snap.hasFollowUpWidget ||
      snap.hasCompleteResponseFooter ||
      (snap.planPillState === 'DONE' && snap.hasActionToolbar)
    );
  }

  function detectRunningSignals(precomputedSnap = null) {
    const snap = precomputedSnap || inspectConversationContent();
    const signals = [];

    let hasStopBtn = false;
    const stopBtns = document.querySelectorAll(
      'button[aria-label="停止回答"], button[aria-label="停止生成"], button[aria-label="Stop response"], button[aria-label="Stop generating"], button.stop, input-area-v2 button[jslog^="188689;"]'
    );
    for (const b of stopBtns) {
      if (!b.disabled && b.getAttribute('aria-disabled') !== 'true' && isElementVisible(b)) {
        signals.push('stop-button');
        hasStopBtn = true;
        break;
      }
    }

    if (snap.hasPendingRequestNode) {
      signals.push('pending-request');
    }

    if (snap.queryCount > 0 && snap.responseCount === 0) {
      signals.push('awaiting-first-response');
    } else if (snap.queryCount > snap.responseCount) {
      signals.push('awaiting-next-response');
    }

    if (snap.runningSubagentCount > 0) {
      signals.push('subagents-running');
    }
    if (snap.blockedSubagentCount > 0) {
      signals.push('subagents-blocked');
    }

    const pendingConfirmBtns = findConfirmButtons();
    if (pendingConfirmBtns.length > 0) {
      signals.push('pending-confirm');
    }

    if (snap.hasUnhydratedConfirmCard) {
      signals.push('unhydrated-confirm-card');
    }

    if (snap.thinkingIsActive) {
      signals.push('thinking-active');
    }

    // v1.14: 若本轮已出现终态错误提示或显式定稿完成标记（且无任何硬活跃信号/刚点确认极短窗），穿透陈旧的 sidebar-in-progress / aria-busy / response-footer-animated
    const postClickGuardMs = (snap.hasFollowUpWidget || snap.hasGoalFooter) ? 6000 : 18000;
    const recentlyClickedConfirm = Date.now() - lastClickTs < postClickGuardMs;
    const canPenetrateStaleSignals =
      !hasStopBtn &&
      signals.length === 0 &&
      !recentlyClickedConfirm &&
      (snap.hasTerminalError || hasExplicitFinalizedDomMarkers(snap));

    if (!canPenetrateStaleSignals) {
      if (snap.lastAriaBusy) {
        signals.push('aria-busy');
      }
      if (snap.hasAnimatedFooter) {
        signals.push('response-footer-animated');
      }
      if (!snap.hasGoalFooter && !snap.hasCompleteResponseFooter) {
        const responses = document.querySelectorAll('model-response');
        const lastResp = responses.length > 0 ? responses[responses.length - 1] : null;
        if (lastResp) {
          const animEls = lastResp.querySelectorAll(
            'chat-loading-animation, mat-progress-bar, mat-spinner, mat-progress-spinner'
          );
          for (const el of animEls) {
            if (isElementVisible(el) && (el.children.length > 0 || (el.shadowRoot && el.shadowRoot.children.length > 0))) {
              signals.push(el.tagName.toLowerCase());
              break;
            }
          }
        }
      }
      if (snap.sidebarBadgeState === 'IN_PROGRESS') {
        signals.push('sidebar-in-progress');
      } else if (isSidebarWaitingForToolConfirm(snap)) {
        signals.push('sidebar-needs-input');
      }
    }

    if (snap.planPillState === 'IN_PROGRESS') {
      signals.push('remy-plan-incomplete');
    }

    if (
      snap.lastRespIsConfirmOnly &&
      (Date.now() - lastClickTs < 180000 ||
        snap.sidebarBadgeState === 'IN_PROGRESS' ||
        isSidebarWaitingForToolConfirm(snap) ||
        snap.planPillState === 'IN_PROGRESS')
    ) {
      signals.push('intermediate-confirm-turn');
    }

    return signals;
  }

  function isTrulyCompletedResponse(snap, signals) {
    if (!snap || snap.responseCount === 0 || snap.hasTerminalError) return false;
    if (signals && signals.length > 0) return false;
    if (snap.hasPendingRequestNode) return false;
    if (snap.thinkingIsActive || !snap.thinkingIsDone) return false;
    if (snap.hasAnimatedFooter || snap.lastAriaBusy) return false;
    if (snap.hasUnhydratedConfirmCard || snap.lastRespIsConfirmOnly) return false;
    if (snap.hasActiveSubagents || snap.hasPendingWidgetInsideLast) return false;
    if (snap.planPillState === 'IN_PROGRESS') return false;
    if (!hasExplicitFinalizedDomMarkers(snap) && (snap.sidebarBadgeState === 'IN_PROGRESS' || isSidebarWaitingForToolConfirm(snap))) {
      return false;
    }
    if (snap.pureAnswerLength < 20 && !snap.hasDeliverableChip && !snap.hasGoalFooter) return false;
    if (!snap.hasCompletedFooter && !snap.hasGoalFooter && !hasExplicitFinalizedDomMarkers(snap)) return false;
    if (snap.confirmCardCount > 0 && !snap.hasGoalFooter && !snap.hasFollowUpWidget && snap.pureAnswerLength < 120) return false;
    return true;
  }

  function hasUnsentUserDraft() {
    const editors = document.querySelectorAll('rich-textarea .ql-editor, .text-input-field [contenteditable="true"], textarea');
    for (const ed of editors) {
      if (!isElementVisible(ed)) continue;
      const txt = (ed.tagName === 'TEXTAREA' ? ed.value : ed.textContent || '').replace(/\u200b/g, '').trim();
      if (txt.length > 0) return true;
    }
    return false;
  }

  // ==================== 4. 低噪幂等通知与事件队列模块 ====================

  function hasDigestBeenNotified(pathname, digest) {
    try {
      return localStorage.getItem(NOTIFIED_DIGEST_PREFIX + pathname) === digest;
    } catch {
      return false;
    }
  }

  function markDigestNotified(pathname, digest) {
    try {
      localStorage.setItem(NOTIFIED_DIGEST_PREFIX + pathname, digest);
    } catch {}
  }

  function updateGlobalTabRegistry(statusLabel, snap) {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_TAB_REGISTRY);
      const reg = raw ? JSON.parse(raw) : {};
      const hexId = ((watchState.pathname.split('/app/')[1] || '').split(/[/?#]/)[0]).trim();
      const convId = hexId ? (hexId.startsWith('c_') ? hexId : 'c_' + hexId) : null;
      const sidebarMap = scanSidebarTaskList();
      const sidebarTitle = (convId && sidebarMap[convId]?.title) || '';
      reg[watchState.pathname] = {
        tabId,
        convId,
        pathname: watchState.pathname,
        url: location.href,
        title: sidebarTitle || (snap.firstQueryText || stripTabPrefix(document.title) || '').slice(0, 80),
        issueId: snap.detectedIssue || null,
        status: statusLabel,
        conversationMode: defaultsState.currentConversationMode,
        effortText: defaultsState.detectedEffortText,
        thinkingHeaderText: snap.thinkingHeaderText || '',
        planPillState: snap.planPillState || 'NONE',
        planPillText: snap.planPillText || '',
        sidebarBadgeState: snap.sidebarBadgeState || 'NONE',
        firstQueryText: snap.firstQueryText || '',
        lastQueryText: snap.lastQueryText || '',
        step: watchState.step,
        refreshCount: watchState.refreshCount,
        clickedCount: watchState.totalClickedInRun,
        lastRespLength: snap.lastRespLength,
        pureAnswerLength: snap.pureAnswerLength,
        lastRespSnippet: (snap.lastRespSnippet || '').slice(0, 500),
        contentHash: snap.contentHash,
        updatedAt: new Date().toISOString(),
      };
      const cutoff = Date.now() - 86400000;
      for (const k of Object.keys(reg)) {
        const t = Date.parse(reg[k]?.updatedAt || '');
        if (!t || t < cutoff) delete reg[k];
      }
      localStorage.setItem(STORAGE_KEY_TAB_REGISTRY, JSON.stringify(reg));
    } catch {}
  }

  function pushCompletionOrBlockEvent(eventObj) {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_EVENT_QUEUE);
      const q = Array.isArray(raw ? JSON.parse(raw) : null) ? JSON.parse(raw) : [];
      q.push(eventObj);
      while (q.length > 50) q.shift();
      localStorage.setItem(STORAGE_KEY_EVENT_QUEUE, JSON.stringify(q));
    } catch {}
  }

  function emitLowNoiseNotification(kind, snap, extraReason = '') {
    const digest = kind + '|' + snap.responseCount + '|' + snap.contentHash + '|' + extraReason;
    if (hasDigestBeenNotified(watchState.pathname, digest)) {
      return;
    }
    markDigestNotified(watchState.pathname, digest);

    const issueTag = snap.detectedIssue ? '[' + snap.detectedIssue + '] ' : '';
    const title =
      kind === 'COMPLETED'
        ? issueTag + 'Gemini 任务已完成'
        : kind === 'NEEDS_HUMAN'
          ? issueTag + 'Gemini 任务需人工接管'
          : kind === 'ERROR'
            ? issueTag + 'Gemini 请求异常或延迟中断'
            : issueTag + 'Gemini 任务疑似长程卡死';

    const summaryBody =
      kind === 'COMPLETED'
        ? '自动确认 ' +
          watchState.totalClickedInRun +
          ' 次 · 刷新 ' +
          watchState.refreshCount +
          ' 次 · ' +
          (snap.lastRespSnippet || '(无文本)').slice(0, 120)
        : '原因：' + extraReason + ' · 已刷新 ' + watchState.refreshCount + ' 次 (' + location.pathname + ')';

    const evRecord = {
      id: 'ev_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      kind,
      title,
      extraReason,
      pathname: watchState.pathname,
      url: location.href,
      issueId: snap.detectedIssue || null,
      clickedCount: watchState.totalClickedInRun,
      refreshCount: watchState.refreshCount,
      lastRespLength: snap.lastRespLength,
        pureAnswerLength: snap.pureAnswerLength,
      lastRespSnippet: (snap.lastRespSnippet || '').slice(0, 500),
      digest,
      at: new Date().toISOString(),
      reportedExternal: false,
    };

    watchState.lastEvent = evRecord;
    pushCompletionOrBlockEvent(evRecord);
    console.log('[Gemini Auto-Confirm v1.2] EVENT:', kind, title, summaryBody);

    const shouldDesktop =
      (kind === 'COMPLETED' && state.notifyConfig.desktopNotifyOnComplete) ||
      (kind !== 'COMPLETED' && state.notifyConfig.desktopNotifyOnBlock);

    if (shouldDesktop && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        new Notification(title, { body: summaryBody, tag: 'gemini_v09_' + watchState.pathname });
      } catch {}
    }
  }

  // ==================== 5. 刷新后滚动到最新位置模块 ====================

  function findChatScroller() {
    const direct =
      document.querySelector('infinite-scroller[data-test-id="chat-history-container"]') ||
      document.querySelector('infinite-scroller.chat-history') ||
      document.querySelector('[data-test-id="chat-history-container"]');
    if (direct && direct.isConnected) return direct;

    let best = null;
    let bestScore = 0;
    const candidates = document.querySelectorAll('infinite-scroller, main [class*="scroll"], chat-window *');
    for (const el of candidates) {
      if (!el.isConnected) continue;
      const st = getComputedStyle(el);
      if (st.overflowY !== 'auto' && st.overflowY !== 'scroll' && st.overflowY !== 'overlay') continue;
      if (el.scrollHeight <= el.clientHeight + 50 || el.clientHeight < 150) continue;
      const score = el.scrollHeight * el.clientHeight;
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }
    return best;
  }

  let scrollLoopTimer = null;
  let scrollUserCancelled = false;
  let userPausedAutoFollow = false;
  let lastAutoFollowScrollTs = 0;

  function getScrollerDistanceFromBottom(scroller = null) {
    const sc = scroller || findChatScroller();
    if (!sc) return -1;
    return Math.max(0, Math.round(sc.scrollHeight - sc.scrollTop - sc.clientHeight));
  }

  function maybeAutoFollowLatest(reason = 'content-update', force = false) {
    if (!watchState.isConversationPage) return false;
    if (reason !== 'manual') {
      if (!state.autoFollowBottom) return false;
      if (!watchState.active || watchState.statusLabel !== 'RUNNING') return false;
    }
    const now = Date.now();
    if (!force && now - lastAutoFollowScrollTs < 800) return false;
    const sc = findChatScroller();
    if (!sc) return false;
    const dist = getScrollerDistanceFromBottom(sc);
    if (dist <= 24 && !force) return false;

    if (document.hidden) {
      lastAutoFollowScrollTs = now;
      performScrollOnce();
      watchState.deferredScrollUntilVisible = true;
      return true;
    }

    // v1.15: 非聚焦可见窗口（!isTabActivelyFocused()）且用户未主动上滚暂停时，不受 260px 阈值截断，确保底部新确认卡始终滚入视口完成 IntersectionObserver 水合
    if (!isTabActivelyFocused() && !userPausedAutoFollow && !isUserActivelyTypingOrInteracting(15000)) {
      lastAutoFollowScrollTs = now;
      performScrollOnce();
      return true;
    }

    // 聚焦前台：仅在 force（如切回 Tab 补齐后台更新或点「到最新」）或用户未上滚且距离底部较近时跟随，绝不抢用户阅读滚动
    if (force || (!userPausedAutoFollow && dist <= 260)) {
      lastAutoFollowScrollTs = now;
      performScrollOnce();
      return true;
    }
    return false;
  }

  function onGlobalWheelForAutoFollow(e) {
    if (document.hidden) return;
    if (e && typeof e.deltaY === 'number') {
      if (e.deltaY < -8) {
        userPausedAutoFollow = true;
      } else if (e.deltaY > 8) {
        const dist = getScrollerDistanceFromBottom();
        if (dist >= 0 && dist <= 80) {
          userPausedAutoFollow = false;
        }
      }
    }
  }
  window.addEventListener('wheel', onGlobalWheelForAutoFollow, { capture: true, passive: true });

  function performScrollOnce() {
    const scroller = findChatScroller();
    if (!scroller) return { found: false, atBottom: false, scrollHeight: 0, scrollTop: 0 };

    const targetTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    if (scroller.scrollTop < targetTop - 2) {
      scroller.scrollTop = scroller.scrollHeight;
    }

    if (scroller.scrollHeight > scroller.clientHeight + 20 && scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 40) {
      const responses = document.querySelectorAll('model-response, user-query');
      const last = responses[responses.length - 1];
      if (last && typeof last.scrollIntoView === 'function') {
        try {
          last.scrollIntoView({ block: 'end', behavior: 'instant' });
        } catch {}
      }
    }

    const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 24;
    if (atBottom) {
      watchState.lastScrollAt = new Date().toISOString();
    }
    return {
      found: true,
      atBottom,
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
      scrollTop: Math.round(scroller.scrollTop),
    };
  }

  let activeScrollCleanup = null;

  function stopScrollLoop(clearPending = true) {
    if (scrollLoopTimer) {
      clearInterval(scrollLoopTimer);
      scrollLoopTimer = null;
    }
    if (typeof activeScrollCleanup === 'function') {
      const fn = activeScrollCleanup;
      activeScrollCleanup = null;
      try { fn(); } catch {}
    }
    if (clearPending) {
      watchState.scrollPending = false;
      watchState.deferredScrollUntilVisible = false;
      saveWatchSession(watchState.pathname, watchState);
    }
  }

  function startPostRefreshScroll() {
    stopScrollLoop(false);
    scrollUserCancelled = false;

    // v1.16: 后台标签页刷新后不再直接退出滚底，允许后台持续滚底催水合（同时保留切回前台兜底标记）
    watchState.deferredScrollUntilVisible = !!document.hidden;
    saveWatchSession(watchState.pathname, watchState);

    const startedAt = Date.now();
    let lastHeight = 0;
    let stableSince = 0;

    const onUserScrollIntent = () => {
      scrollUserCancelled = true;
      stopScrollLoop(true);
      cleanupListeners();
    };
    const cleanupListeners = () => {
      window.removeEventListener('wheel', onUserScrollIntent, true);
      window.removeEventListener('touchmove', onUserScrollIntent, true);
      if (activeScrollCleanup === cleanupListeners) activeScrollCleanup = null;
    };
    activeScrollCleanup = cleanupListeners;
    window.addEventListener('wheel', onUserScrollIntent, { capture: true, passive: true });
    window.addEventListener('touchmove', onUserScrollIntent, { capture: true, passive: true });

    const tick = () => {
      if (scrollUserCancelled) {
        cleanupListeners();
        return;
      }
      if (document.hidden) {
        // 后台态继续执行滚底，但保留 deferredScrollUntilVisible 以便用户切回前台时再补滚一次
        watchState.deferredScrollUntilVisible = true;
      }

      const res = performScrollOnce();
      const now = Date.now();
      const hasContent = res.scrollHeight > res.clientHeight + 20 || document.querySelectorAll('model-response').length > 0;

      if (res.found && res.scrollHeight > 0 && hasContent) {
        if (res.scrollHeight !== lastHeight) {
          lastHeight = res.scrollHeight;
          stableSince = now;
        } else if (res.atBottom && stableSince > 0 && now - stableSince >= SCROLL_STABLE_MS) {
          stopScrollLoop(true);
          cleanupListeners();
          return;
        }
      }

      if (now - startedAt >= SCROLL_MAX_MS) {
        stopScrollLoop(true);
        cleanupListeners();
      }
    };

    tick();
    scrollLoopTimer = setInterval(tick, 350);
  }

  // ==================== 6. 页面右下角极简无抖动状态角标 (Trusted Types 安全) ====================

  // ==================== 6.2 页面内 Agent Traces 实时耗时与时间线 (v1.5, 兼容后台节流/睡眠冻结/自动刷新续计) ====================
  const TRACE_MAX_EVENTS = 25;
  let wakeReloadGraceUntilTs = 0;

  function formatDurationCompact(ms) {
    const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    const pad = (n) => (n < 10 ? '0' + n : String(n));
    if (h > 0) return h + ':' + pad(m) + ':' + pad(s);
    return pad(m) + ':' + pad(s);
  }

  function formatShortTime(ts) {
    try {
      const d = new Date(ts);
      const pad = (n) => (n < 10 ? '0' + n : String(n));
      return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
    } catch {
      return '--:--:--';
    }
  }

  function loadTraceSession(pathname = location.pathname) {
    try {
      const raw = sessionStorage.getItem(SESSION_TRACE_PREFIX + pathname);
      if (raw) {
        const p = JSON.parse(raw);
        if (p && typeof p === 'object') {
          return {
            pathname,
            phaseKey: p.phaseKey || 'IDLE',
            phaseStartedAt: Number(p.phaseStartedAt) || Date.now(),
            lastTickAt: Number(p.lastTickAt) || Date.now(),
            thinkingMs: Math.max(0, Number(p.thinkingMs) || 0),
            runningMs: Math.max(0, Number(p.runningMs) || 0),
            waitingHumanMs: Math.max(0, Number(p.waitingHumanMs) || 0),
            sleepGapMs: Math.max(0, Number(p.sleepGapMs) || 0),
            wakeCount: Math.max(0, Number(p.wakeCount) || 0),
            events: Array.isArray(p.events) ? p.events.slice(-TRACE_MAX_EVENTS) : [],
          };
        }
      }
    } catch {}
    const now = Date.now();
    return {
      pathname,
      phaseKey: 'IDLE',
      phaseStartedAt: now,
      lastTickAt: now,
      thinkingMs: 0,
      runningMs: 0,
      waitingHumanMs: 0,
      sleepGapMs: 0,
      wakeCount: 0,
      events: [],
    };
  }

  let traceState = loadTraceSession(location.pathname);

  function saveTraceSession() {
    try {
      sessionStorage.setItem(SESSION_TRACE_PREFIX + traceState.pathname, JSON.stringify(traceState));
    } catch {}
  }

  function switchTraceSession(newPath) {
    if (traceState.pathname === newPath) return;
    saveTraceSession();
    traceState = loadTraceSession(newPath);
  }

  function recordTraceEvent(kind, label, detail = '') {
    const now = Date.now();
    const lastEv = traceState.events[traceState.events.length - 1];
    if (lastEv && lastEv.kind === kind && lastEv.label === label && lastEv.detail === detail && now - lastEv.ts < 3000) {
      return;
    }
    traceState.events.push({ ts: now, kind, label, detail: String(detail || '').slice(0, 90) });
    if (traceState.events.length > TRACE_MAX_EVENTS) {
      traceState.events = traceState.events.slice(-TRACE_MAX_EVENTS);
    }
    saveTraceSession();
  }

  function accumulateTraceDurations(nextPhaseKey, nowOverride = null) {
    const now = typeof nowOverride === 'number' ? nowOverride : Date.now();
    const rawDelta = Math.max(0, now - (traceState.lastTickAt || now));
    traceState.lastTickAt = now;

    // 区分「后台 Tab 节流 (<= 5m)」与「系统睡眠/标签页深度冻结 (> 5m)」：
    // 后台正常节流完整计入真实耗时（不丢秒）；睡眠/冻结空洞单独记入 sleepGapMs 且加 8s 网络恢复缓冲，不污染思考耗时也不在断网瞬间误刷白页
    if (rawDelta > SLEEP_GAP_THRESHOLD_MS) {
      traceState.sleepGapMs += rawDelta;
      traceState.wakeCount += 1;
      if (typeof stepRecoveryState !== 'undefined' && stepRecoveryState) {
        stepRecoveryState.lastProgressAt = Math.min(now, (stepRecoveryState.lastProgressAt || now) + rawDelta);
        saveStepRecoverySession();
      }
      wakeReloadGraceUntilTs = Math.max(wakeReloadGraceUntilTs, now + WAKE_RELOAD_GRACE_MS);
      recordTraceEvent('sleep-wake', '💤 睡眠/冻结唤醒', '间隔 ' + formatDurationCompact(rawDelta) + ' (已保护防误刷)');
    } else if (rawDelta > 0) {
      if (traceState.phaseKey === 'THINKING') {
        traceState.thinkingMs += rawDelta;
        traceState.runningMs += rawDelta;
      } else if (traceState.phaseKey === 'RUNNING' || traceState.phaseKey === 'QUIET_WAIT') {
        traceState.runningMs += rawDelta;
      } else if (traceState.phaseKey === 'NEEDS_HUMAN') {
        traceState.waitingHumanMs += rawDelta;
      }
    }

    if (nextPhaseKey && nextPhaseKey !== traceState.phaseKey) {
      const prevKey = traceState.phaseKey;
      const prevDur = Math.max(0, now - (traceState.phaseStartedAt || now));
      const PHASE_LABELS = {
        THINKING: '🧠 深入思考',
        RUNNING: '🟢 运行/输出',
        QUIET_WAIT: '🟡 静默等待',
        NEEDS_HUMAN: '🔴 需人工接管',
        STALLED: '🟠 疑似卡死',
        ERROR: '⚠️ 异常/中断',
        COMPLETED: '✅ 已完成',
        PAUSED: '⏸️ 已暂停',
        IDLE: '⚪ 空闲待命',
      };
      if (prevKey !== 'IDLE' && prevDur >= 2000) {
        recordTraceEvent('phase-end', (PHASE_LABELS[prevKey] || prevKey) + ' 阶段结束', '持续 ' + formatDurationCompact(prevDur));
      }
      traceState.phaseKey = nextPhaseKey;
      traceState.phaseStartedAt = now;
      if (nextPhaseKey !== 'IDLE') {
        recordTraceEvent('phase-start', '进入 ' + (PHASE_LABELS[nextPhaseKey] || nextPhaseKey), document.hidden ? '后台' : '前台');
      }
      saveTraceSession();
    }
  }

  function computeTraceStatsSnapshot() {
    const now = Date.now();
    const phaseKey = getEffectiveTabStatusKey();
    accumulateTraceDurations(phaseKey, now);
    const runStartTs = watchState.runStartedAt ? Date.parse(watchState.runStartedAt) || 0 : 0;
    const isUsingWallClock = runStartTs > 0 && (watchState.active || watchState.statusLabel === 'RUNNING' || watchState.statusLabel === 'NEEDS_HUMAN');
    const accumulatedActiveMs = Math.max(traceState.runningMs + traceState.waitingHumanMs, traceState.thinkingMs);
    const rawWallElapsed = isUsingWallClock ? Math.max(0, now - runStartTs) : accumulatedActiveMs;
    const wallMinusSleep = Math.max(0, rawWallElapsed - traceState.sleepGapMs);
    // v1.9 若跨天/多轮续跑导致 wallMinusSleep 远超真实累计活跃耗时 (>2x 且差值 >10min)，回落到真实累计活跃耗时，防止出现 14:41:10 假耗时
    const activeElapsedMs =
      isUsingWallClock && accumulatedActiveMs > 0 && wallMinusSleep > accumulatedActiveMs * 2 + 600000
        ? accumulatedActiveMs
        : (isUsingWallClock ? wallMinusSleep : accumulatedActiveMs);
    const phaseElapsedMs = Math.max(0, now - (traceState.phaseStartedAt || now));
    const quietMs = Math.max(0, now - (lastContentChangeTs || pageBootAt));
    const nextRefreshRemainSec = nextRefreshTs > now ? Math.ceil((nextRefreshTs - now) / 1000) : null;
    const thinkingPct = activeElapsedMs > 0 ? Math.min(100, Math.round((traceState.thinkingMs / activeElapsedMs) * 100)) : 0;
    return {
      phaseKey,
      statusLabel: watchState.statusLabel,
      visibility: document.hidden ? 'background' : 'foreground',
      totalElapsedMs: activeElapsedMs,
      totalElapsedText: formatDurationCompact(activeElapsedMs),
      wallElapsedMs: rawWallElapsed,
      phaseElapsedMs,
      phaseElapsedText: formatDurationCompact(phaseElapsedMs),
      thinkingMs: traceState.thinkingMs,
      thinkingText: formatDurationCompact(traceState.thinkingMs),
      thinkingPct,
      runningMs: traceState.runningMs,
      waitingHumanMs: traceState.waitingHumanMs,
      sleepGapMs: traceState.sleepGapMs,
      sleepGapText: formatDurationCompact(traceState.sleepGapMs),
      wakeCount: traceState.wakeCount,
      wakeGraceRemainSec: wakeReloadGraceUntilTs > now ? Math.ceil((wakeReloadGraceUntilTs - now) / 1000) : 0,
      quietMs,
      quietText: formatDurationCompact(quietMs),
      nextRefreshRemainSec,
      clickedCount: watchState.totalClickedInRun || 0,
      refreshCount: watchState.refreshCount || 0,
      signals: Array.isArray(watchState.runningSignals) ? [...watchState.runningSignals] : [],
      events: traceState.events.slice().reverse(),
    };
  }

  let badgeRoot = null;
  let badgeTextNode = null;
  let badgeTraceBtn = null;
  let tracePanelRoot = null;
  let traceHeaderStatusNode = null;
  let traceHeaderElapsedNode = null;
  let traceKpiElapsedVal = null;
  let traceKpiElapsedSub = null;
  let traceKpiThinkVal = null;
  let traceKpiThinkSub = null;
  let traceKpiQuietVal = null;
  let traceKpiQuietSub = null;
  let traceKpiActVal = null;
  let traceKpiActSub = null;
  let traceSignalsBox = null;
  let traceEventsBox = null;
  let traceTickIntervalId = null;

  function makeKpiCard(titleText) {
    const card = document.createElement('div');
    Object.assign(card.style, {
      backgroundColor: 'rgba(255, 255, 255, 0.05)',
      border: '1px solid rgba(255, 255, 255, 0.08)',
      borderRadius: '8px',
      padding: '7px 9px',
      display: 'flex',
      flexDirection: 'column',
      gap: '2px',
    });
    const title = document.createElement('div');
    title.textContent = titleText;
    Object.assign(title.style, { fontSize: '10px', color: '#9aa0a6', letterSpacing: '0.2px' });
    const val = document.createElement('div');
    val.textContent = '00:00';
    Object.assign(val.style, { fontSize: '14px', fontWeight: '600', color: '#f1f3f4', fontVariantNumeric: 'tabular-nums' });
    const sub = document.createElement('div');
    sub.textContent = '-';
    Object.assign(sub.style, { fontSize: '10px', color: '#bdc1c6', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' });
    card.appendChild(title);
    card.appendChild(val);
    card.appendChild(sub);
    return { card, val, sub };
  }

  function ensureTracePanel() {
    if (!state.badgeVisible || !state.tracePanelOpen || !document.body) {
      if (tracePanelRoot && tracePanelRoot.isConnected) tracePanelRoot.style.display = 'none';
      return;
    }
    if (!tracePanelRoot) {
      const existing = document.getElementById('gemini-auto-confirm-trace-panel-v15');
      if (existing) existing.remove();
    }
    if (tracePanelRoot && tracePanelRoot.isConnected) {
      tracePanelRoot.style.display = 'flex';
      return;
    }

    tracePanelRoot = document.createElement('div');
    tracePanelRoot.id = 'gemini-auto-confirm-trace-panel-v15';
    Object.assign(tracePanelRoot.style, {
      position: 'fixed',
      right: '14px',
      bottom: '50px',
      width: '352px',
      maxHeight: '475px',
      zIndex: '2147483640',
      display: 'flex',
      flexDirection: 'column',
      gap: '8px',
      padding: '10px 12px',
      borderRadius: '12px',
      backgroundColor: 'rgba(20, 21, 26, 0.94)',
      color: '#e8eaed',
      border: '1px solid rgba(255, 255, 255, 0.12)',
      boxShadow: '0 8px 28px rgba(0,0,0,0.42)',
      backdropFilter: 'blur(10px)',
      fontFamily: "'Google Sans', system-ui, -apple-system, sans-serif",
      fontSize: '12px',
      lineHeight: '1.35',
    });

    const header = document.createElement('div');
    Object.assign(header.style, { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' });
    const leftH = document.createElement('div');
    Object.assign(leftH.style, { display: 'flex', alignItems: 'center', gap: '6px', fontWeight: '600', fontSize: '12px' });
    traceHeaderStatusNode = document.createElement('span');
    traceHeaderStatusNode.textContent = 'Agent Traces';
    leftH.appendChild(traceHeaderStatusNode);

    const rightH = document.createElement('div');
    Object.assign(rightH.style, { display: 'flex', alignItems: 'center', gap: '6px' });
    traceHeaderElapsedNode = document.createElement('span');
    Object.assign(traceHeaderElapsedNode.style, { fontSize: '11px', color: '#a8c7fa', fontVariantNumeric: 'tabular-nums' });

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.textContent = '清空';
    Object.assign(resetBtn.style, {
      border: '1px solid rgba(255,255,255,0.16)',
      background: 'rgba(255,255,255,0.06)',
      color: '#cbd5e1',
      borderRadius: '6px',
      padding: '1px 6px',
      fontSize: '10px',
      cursor: 'pointer',
    });
    resetBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const now = Date.now();
      traceState.thinkingMs = 0;
      traceState.runningMs = 0;
      traceState.waitingHumanMs = 0;
      traceState.sleepGapMs = 0;
      traceState.wakeCount = 0;
      traceState.phaseStartedAt = now;
      traceState.lastTickAt = now;
      traceState.events = [];
      saveTraceSession();
      renderTracePanel();
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '✕';
    Object.assign(closeBtn.style, {
      border: 'none',
      background: 'transparent',
      color: '#9aa0a6',
      fontSize: '12px',
      cursor: 'pointer',
      padding: '0 2px',
    });
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.setTracePanelOpen(false);
    });

    rightH.appendChild(traceHeaderElapsedNode);
    rightH.appendChild(resetBtn);
    rightH.appendChild(closeBtn);
    header.appendChild(leftH);
    header.appendChild(rightH);
    tracePanelRoot.appendChild(header);

    const quickBar = document.createElement('div');
    Object.assign(quickBar.style, {
      display: 'flex',
      flexWrap: 'wrap',
      gap: '5px',
    });
    const makeQuickBtn = (getLabel, getActive, onClick) => {
      const b = document.createElement('button');
      b.type = 'button';
      Object.assign(b.style, {
        border: '1px solid rgba(255,255,255,0.16)',
        borderRadius: '999px',
        padding: '2px 8px',
        fontSize: '10px',
        cursor: 'pointer',
        color: '#e8eaed',
        backgroundColor: 'rgba(255,255,255,0.06)',
        transition: 'background-color 0.15s ease',
      });
      b.__sync = () => {
        b.textContent = getLabel();
        const active = getActive();
        if (active === true) {
          b.style.backgroundColor = 'rgba(34, 197, 94, 0.22)';
          b.style.borderColor = 'rgba(34, 197, 94, 0.45)';
          b.style.color = '#dcfce7';
        } else if (active === false) {
          b.style.backgroundColor = 'rgba(255, 255, 255, 0.05)';
          b.style.borderColor = 'rgba(255, 255, 255, 0.14)';
          b.style.color = '#9aa0a6';
        } else {
          b.style.backgroundColor = 'rgba(59, 130, 246, 0.2)';
          b.style.borderColor = 'rgba(96, 165, 250, 0.4)';
          b.style.color = '#dbeafe';
        }
      };
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick();
        b.__sync();
        renderBadgeText();
      });
      b.__sync();
      quickBar.appendChild(b);
      return b;
    };
    tracePanelRoot.__quickBtns = [
      makeQuickBtn(() => (state.enabled ? '⚡ 自动确认: 开' : '⏸ 自动确认: 关'), () => state.enabled, () => state.setEnabled(!state.enabled)),
      makeQuickBtn(() => (state.autoFollowBottom ? '⬇ 运行中跟底: 开' : '⬇ 运行中跟底: 关'), () => state.autoFollowBottom, () => state.setAutoFollowBottom(!state.autoFollowBottom)),
      makeQuickBtn(() => (state.blockDanger ? '🛡 高危拦截: 开' : '🛡 高危拦截: 关'), () => state.blockDanger, () => state.setBlockDanger(!state.blockDanger)),
      makeQuickBtn(() => '⬇ 到最新', () => null, () => state.scrollToLatestNow()),
      makeQuickBtn(() => '🔄 刷新', () => null, () => { location.reload(); }),
    ];
    tracePanelRoot.appendChild(quickBar);

    // ==================== v1.13 默认行为配置卡片（模式 + 模型 + 思考等级，纯 DOM 零 innerHTML 满足 Trusted Types） ====================
    const defaultsCard = document.createElement('div');
    Object.assign(defaultsCard.style, {
      display: 'flex',
      flexDirection: 'column',
      gap: '6px',
      padding: '8px 9px',
      borderRadius: '8px',
      backgroundColor: 'rgba(255, 255, 255, 0.045)',
      border: '1px solid rgba(168, 199, 250, 0.18)',
    });

    const defHeader = document.createElement('div');
    Object.assign(defHeader.style, {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '6px',
    });
    const defTitle = document.createElement('span');
    defTitle.textContent = '🎯 默认行为 (新建会话自动选择)';
    Object.assign(defTitle.style, { fontSize: '11px', fontWeight: '600', color: '#d2e3fc' });

    const applyNowBtn = document.createElement('button');
    applyNowBtn.type = 'button';
    applyNowBtn.textContent = '↺ 立即应用';
    Object.assign(applyNowBtn.style, {
      border: '1px solid rgba(168, 199, 250, 0.38)',
      backgroundColor: 'rgba(59, 130, 246, 0.2)',
      color: '#dbeafe',
      borderRadius: '6px',
      padding: '1px 7px',
      fontSize: '10px',
      cursor: 'pointer',
    });
    applyNowBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.applyDefaultsNow();
      renderTracePanel();
    });
    defHeader.appendChild(defTitle);
    defHeader.appendChild(applyNowBtn);
    defaultsCard.appendChild(defHeader);

    const selectorsGrid = document.createElement('div');
    Object.assign(selectorsGrid.style, {
      display: 'grid',
      gridTemplateColumns: '1fr 1.25fr 0.95fr',
      gap: '5px',
    });

    const makeLabeledSelect = (labelText) => {
      const wrap = document.createElement('label');
      Object.assign(wrap.style, { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: '0' });
      const cap = document.createElement('span');
      cap.textContent = labelText;
      Object.assign(cap.style, { fontSize: '9.5px', color: '#9aa0a6' });
      const sel = document.createElement('select');
      Object.assign(sel.style, {
        width: '100%',
        borderRadius: '6px',
        border: '1px solid rgba(255, 255, 255, 0.18)',
        backgroundColor: '#1b1d24',
        color: '#e8eaed',
        padding: '3px 4px',
        fontSize: '10.5px',
        outline: 'none',
        cursor: 'pointer',
      });
      sel.addEventListener('click', (e) => e.stopPropagation());
      wrap.appendChild(cap);
      wrap.appendChild(sel);
      selectorsGrid.appendChild(wrap);
      return sel;
    };

    const modeSelect = makeLabeledSelect('默认模式');
    for (const opt of BUILTIN_MODE_OPTIONS) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      modeSelect.appendChild(o);
    }

    const modelSelect = makeLabeledSelect('默认模型');
    const effortSelect = makeLabeledSelect('对话思考');
    for (const opt of BUILTIN_EFFORT_OPTIONS) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      effortSelect.appendChild(o);
    }
    defaultsCard.appendChild(selectorsGrid);

    const customModelRow = document.createElement('div');
    Object.assign(customModelRow.style, {
      display: 'none',
      alignItems: 'center',
      gap: '5px',
    });
    const customModelInput = document.createElement('input');
    customModelInput.type = 'text';
    customModelInput.placeholder = '输入模型关键字或 16位 data-mode-id';
    Object.assign(customModelInput.style, {
      flex: '1',
      minWidth: '0',
      borderRadius: '6px',
      border: '1px solid rgba(255, 255, 255, 0.2)',
      backgroundColor: '#14161c',
      color: '#e8eaed',
      padding: '3px 6px',
      fontSize: '10.5px',
      outline: 'none',
    });
    const customModelSaveBtn = document.createElement('button');
    customModelSaveBtn.type = 'button';
    customModelSaveBtn.textContent = '保存';
    Object.assign(customModelSaveBtn.style, {
      border: '1px solid rgba(34, 197, 94, 0.45)',
      backgroundColor: 'rgba(34, 197, 94, 0.2)',
      color: '#dcfce7',
      borderRadius: '6px',
      padding: '2px 7px',
      fontSize: '10px',
      cursor: 'pointer',
    });
    const commitCustomModel = () => {
      const v = customModelInput.value.trim();
      if (!v) return;
      state.setDefaultModel(v);
      refreshModelSelectOptions();
      syncDefaultsControls();
    };
    customModelInput.addEventListener('click', (e) => e.stopPropagation());
    customModelInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        commitCustomModel();
      }
    });
    customModelSaveBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      commitCustomModel();
    });
    customModelRow.appendChild(customModelInput);
    customModelRow.appendChild(customModelSaveBtn);
    defaultsCard.appendChild(customModelRow);

    const defSummaryNode = document.createElement('div');
    Object.assign(defSummaryNode.style, {
      fontSize: '10px',
      color: '#9aa0a6',
      display: 'flex',
      justifyContent: 'space-between',
      gap: '6px',
    });
    defaultsCard.appendChild(defSummaryNode);

    const refreshModelSelectOptions = () => {
      while (modelSelect.firstChild) modelSelect.removeChild(modelSelect.firstChild);
      const builtinIds = new Set();
      for (const key of BUILTIN_MODEL_ORDER) {
        const spec = BUILTIN_MODEL_SPECS[key];
        if (spec.modeId) builtinIds.add(spec.modeId);
        const o = document.createElement('option');
        o.value = key;
        o.textContent = spec.optionLabel;
        modelSelect.appendChild(o);
      }
      const extraDiscovered = discoveredModels.filter((m) => m.modeId && !builtinIds.has(m.modeId));
      if (extraDiscovered.length > 0) {
        const grp = document.createElement('optgroup');
        grp.label = '页面已发现模型';
        for (const m of extraDiscovered) {
          const o = document.createElement('option');
          o.value = 'id:' + m.modeId;
          o.textContent = m.label + (m.sublabel ? ' (' + m.sublabel.slice(0, 10) + ')' : '');
          grp.appendChild(o);
        }
        modelSelect.appendChild(grp);
      }
      const curModel = state.defaultsConfig.model;
      const hasDirectOption = Array.from(modelSelect.options).some((o) => o.value === curModel);
      if (curModel !== 'keep' && !hasDirectOption) {
        const customActiveOpt = document.createElement('option');
        customActiveOpt.value = curModel;
        customActiveOpt.textContent = '自定义: ' + formatModelChoiceDisplay(curModel);
        modelSelect.appendChild(customActiveOpt);
      }
      const keepOpt = document.createElement('option');
      keepOpt.value = 'keep';
      keepOpt.textContent = '保持默认 (不切)';
      modelSelect.appendChild(keepOpt);

      const customTriggerOpt = document.createElement('option');
      customTriggerOpt.value = '__custom__';
      customTriggerOpt.textContent = '✎ 自定义匹配...';
      modelSelect.appendChild(customTriggerOpt);
    };

    const syncDefaultsControls = () => {
      const cfg = state.defaultsConfig;
      if (document.activeElement !== modeSelect) modeSelect.value = cfg.mode;
      if (document.activeElement !== effortSelect) effortSelect.value = cfg.effort;
      if (document.activeElement !== modelSelect && modelSelect.value !== '__custom__') {
        if (!Array.from(modelSelect.options).some((o) => o.value === cfg.model)) {
          refreshModelSelectOptions();
        }
        modelSelect.value = cfg.model;
      }
      if (modelSelect.value !== '__custom__' && document.activeElement !== customModelInput) {
        const isCustomVal = cfg.model.startsWith('text:') || (cfg.model.startsWith('id:') && !Array.from(modelSelect.options).some((o) => o.value === cfg.model));
        customModelRow.style.display = isCustomVal ? 'flex' : 'none';
      }
      const curModeTxt = defaultsState.currentConversationMode === 'TASK' ? 'Task' : defaultsState.currentConversationMode === 'CHAT' ? 'Chat' : '未知';
      const curModelTxt = defaultsState.detectedEffortText || '未检出';
      const manualOverrides = [];
      if (defaultsState.userManuallyChoseMode) manualOverrides.push('模式');
      if (defaultsState.userManuallyChoseModel) manualOverrides.push('模型');
      if (defaultsState.userManuallyChoseEffort) manualOverrides.push('思考');
      const rightHint = manualOverrides.length > 0
        ? '本轮手动: ' + manualOverrides.join('/')
        : '默认: ' + (BUILTIN_MODE_OPTIONS.find((x) => x.value === cfg.mode)?.shortLabel || cfg.mode) + ' · ' + formatModelChoiceDisplay(cfg.model) + (cfg.mode !== 'task' && cfg.effort !== 'keep' ? ' · ' + (BUILTIN_EFFORT_OPTIONS.find((x) => x.value === cfg.effort)?.shortLabel || cfg.effort) : '');
      defSummaryNode.textContent = '当前: ' + curModeTxt + ' · ' + curModelTxt + '  |  ' + rightHint;
    };

    modeSelect.addEventListener('change', (e) => {
      e.stopPropagation();
      state.setDefaultMode(modeSelect.value);
      syncDefaultsControls();
    });
    modelSelect.addEventListener('change', (e) => {
      e.stopPropagation();
      if (modelSelect.value === '__custom__') {
        customModelRow.style.display = 'flex';
        const cur = state.defaultsConfig.model;
        customModelInput.value = cur.startsWith('text:') ? cur.slice(5) : cur.startsWith('id:') ? cur.slice(3) : '';
        customModelInput.focus();
        return;
      }
      customModelRow.style.display = 'none';
      state.setDefaultModel(modelSelect.value);
      syncDefaultsControls();
    });
    effortSelect.addEventListener('change', (e) => {
      e.stopPropagation();
      state.setDefaultEffort(effortSelect.value);
      syncDefaultsControls();
    });

    refreshModelSelectOptions();
    syncDefaultsControls();
    tracePanelRoot.__refreshModelSelectOptions = refreshModelSelectOptions;
    tracePanelRoot.__syncDefaultsControls = syncDefaultsControls;
    tracePanelRoot.appendChild(defaultsCard);

    const grid = document.createElement('div');
    Object.assign(grid.style, { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' });
    const k1 = makeKpiCard('⏱️ 活跃任务耗时');
    traceKpiElapsedVal = k1.val; traceKpiElapsedSub = k1.sub;
    const k2 = makeKpiCard('🧠 深入思考累计');
    traceKpiThinkVal = k2.val; traceKpiThinkSub = k2.sub;
    const k3 = makeKpiCard('⏳ 内容静默 / 刷新');
    traceKpiQuietVal = k3.val; traceKpiQuietSub = k3.sub;
    const k4 = makeKpiCard('⚡ 确认 & 刷新');
    traceKpiActVal = k4.val; traceKpiActSub = k4.sub;
    grid.appendChild(k1.card);
    grid.appendChild(k2.card);
    grid.appendChild(k3.card);
    grid.appendChild(k4.card);
    tracePanelRoot.appendChild(grid);

    traceSignalsBox = document.createElement('div');
    Object.assign(traceSignalsBox.style, { display: 'flex', flexWrap: 'wrap', gap: '4px' });
    tracePanelRoot.appendChild(traceSignalsBox);

    const tlTitle = document.createElement('div');
    tlTitle.textContent = '最近 Trace 时间线';
    Object.assign(tlTitle.style, { fontSize: '10px', color: '#9aa0a6', marginTop: '2px' });
    tracePanelRoot.appendChild(tlTitle);

    traceEventsBox = document.createElement('div');
    Object.assign(traceEventsBox.style, {
      display: 'flex',
      flexDirection: 'column',
      gap: '4px',
      maxHeight: '148px',
      overflowY: 'auto',
      paddingRight: '2px',
    });
    tracePanelRoot.appendChild(traceEventsBox);

    document.body.appendChild(tracePanelRoot);
  }

  function renderTracePanel(precomputedStats = null) {
    ensureTracePanel();
    if (!tracePanelRoot || !state.tracePanelOpen || !state.badgeVisible) return;
    const st = precomputedStats || computeTraceStatsSnapshot();

    const STATUS_NAMES = {
      THINKING: '🧠 深入思考中',
      RUNNING: '🟢 运行中',
      QUIET_WAIT: '🟡 静默等待',
      NEEDS_HUMAN: '🔴 需人工接管',
      STALLED: '🟠 疑似卡死',
      ERROR: '⚠️ 异常/中断',
      COMPLETED: '✅ 已完成',
      PAUSED: '⏸️ 已暂停',
      IDLE: '⚪ 待命',
    };
    traceHeaderStatusNode.textContent = 'Agent Traces · ' + (STATUS_NAMES[st.phaseKey] || st.phaseKey);
    traceHeaderElapsedNode.textContent = 'v' + state.version;
    if (Array.isArray(tracePanelRoot.__quickBtns)) {
      for (const qb of tracePanelRoot.__quickBtns) {
        try { qb.__sync(); } catch {}
      }
    }
    if (typeof tracePanelRoot.__syncDefaultsControls === 'function') {
      try { tracePanelRoot.__syncDefaultsControls(); } catch {}
    }

    traceKpiElapsedVal.textContent = st.totalElapsedText;
    traceKpiElapsedSub.textContent =
      '当前阶段 ' + st.phaseElapsedText + (st.wakeCount > 0 ? ' · 休眠扣减 ' + st.sleepGapText : '');

    traceKpiThinkVal.textContent = st.thinkingText;
    traceKpiThinkSub.textContent = st.totalElapsedMs > 0 ? '占活跃耗时 ' + st.thinkingPct + '%' : '暂无思考累计';

    traceKpiQuietVal.textContent = st.quietText;
    const stepStallElapsedSec = Math.max(0, Math.floor((Date.now() - (stepRecoveryState.lastProgressAt || Date.now())) / 1000));
    const stepLimitSec = state.stepRecoveryConfig?.timeoutSec || DEFAULT_STEP_STALL_TIMEOUT_SEC;
    traceKpiQuietSub.textContent =
      st.wakeGraceRemainSec > 0
        ? '唤醒缓冲 ' + st.wakeGraceRemainSec + 's'
        : '单步 ' + formatDurationCompact(stepStallElapsedSec * 1000) + '/' + formatDurationCompact(stepLimitSec * 1000) + (st.nextRefreshRemainSec !== null ? ' · ' + st.nextRefreshRemainSec + 's刷' : '');

    traceKpiActVal.textContent = st.clickedCount + ' 次确认 · ' + st.refreshCount + ' 次刷';
    traceKpiActSub.textContent = (watchState.detectedIssue ? watchState.detectedIssue + ' · ' : '') + (watchState.isLeaderTab ? 'Leader Tab' : 'Follower Tab');

    while (traceSignalsBox.firstChild) traceSignalsBox.removeChild(traceSignalsBox.firstChild);
    const sigList = st.signals.length > 0 ? st.signals : ['idle'];
    for (const sig of sigList.slice(0, 8)) {
      const pill = document.createElement('span');
      pill.textContent = sig;
      Object.assign(pill.style, {
        fontSize: '10px',
        padding: '1px 6px',
        borderRadius: '999px',
        backgroundColor: sig === 'thinking-active' ? 'rgba(139, 92, 246, 0.28)' : sig === 'idle' ? 'rgba(255,255,255,0.08)' : 'rgba(34, 197, 94, 0.2)',
        color: sig === 'thinking-active' ? '#ddd6fe' : sig === 'idle' ? '#9aa0a6' : '#bbf7d0',
        border: '1px solid rgba(255,255,255,0.08)',
      });
      traceSignalsBox.appendChild(pill);
    }

    while (traceEventsBox.firstChild) traceEventsBox.removeChild(traceEventsBox.firstChild);
    if (st.events.length === 0) {
      const empty = document.createElement('div');
      empty.textContent = '暂无流转事件，任务运行时将自动记录…';
      Object.assign(empty.style, { fontSize: '11px', color: '#80868b', padding: '4px 0' });
      traceEventsBox.appendChild(empty);
    } else {
      for (const ev of st.events.slice(0, 15)) {
        const row = document.createElement('div');
        Object.assign(row.style, {
          display: 'flex',
          alignItems: 'baseline',
          justifyContent: 'space-between',
          gap: '6px',
          fontSize: '11px',
          padding: '3px 6px',
          borderRadius: '6px',
          backgroundColor: 'rgba(255,255,255,0.035)',
        });
        const left = document.createElement('span');
        left.textContent = ev.label + (ev.detail ? ' · ' + ev.detail : '');
        Object.assign(left.style, { color: '#e8eaed', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1' });
        const tm = document.createElement('span');
        tm.textContent = formatShortTime(ev.ts);
        Object.assign(tm.style, { color: '#9aa0a6', fontSize: '10px', flexShrink: '0', fontVariantNumeric: 'tabular-nums' });
        row.appendChild(left);
        row.appendChild(tm);
        traceEventsBox.appendChild(row);
      }
    }
  }

  function ensureStatusBadge() {
    if (!state.badgeVisible || !document.body) {
      if (badgeRoot && badgeRoot.isConnected) badgeRoot.style.display = 'none';
      if (tracePanelRoot && tracePanelRoot.isConnected) tracePanelRoot.style.display = 'none';
      return;
    }
    if (!badgeRoot) {
      const existing = document.getElementById('gemini-auto-confirm-badge-v06');
      if (existing) existing.remove();
    }
    if (badgeRoot && badgeRoot.isConnected) {
      badgeRoot.style.display = 'inline-flex';
      return;
    }

    badgeRoot = document.createElement('div');
    badgeRoot.id = 'gemini-auto-confirm-badge-v06';
    Object.assign(badgeRoot.style, {
      position: 'fixed',
      right: '14px',
      bottom: '14px',
      zIndex: '2147483640',
      display: 'inline-flex',
      alignItems: 'center',
      gap: '6px',
      padding: '5px 10px',
      borderRadius: '999px',
      fontSize: '12px',
      lineHeight: '16px',
      fontFamily: "'Google Sans', system-ui, -apple-system, sans-serif",
      backgroundColor: 'rgba(28, 29, 33, 0.86)',
      color: '#e8eaed',
      boxShadow: '0 2px 8px rgba(0,0,0,0.24)',
      cursor: 'pointer',
      userSelect: 'none',
      backdropFilter: 'blur(6px)',
      transition: 'opacity 0.2s ease',
      opacity: '0.84',
      fontVariantNumeric: 'tabular-nums',
    });

    badgeTextNode = document.createElement('span');
    badgeTextNode.textContent = 'AutoConfirm v1.5';
    badgeRoot.appendChild(badgeTextNode);

    const badgeScrollBtn = document.createElement('span');
    badgeScrollBtn.textContent = '⬇';
    badgeScrollBtn.title = '立即滚动到最新消息并恢复自动跟随';
    Object.assign(badgeScrollBtn.style, {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '0 4px',
      marginLeft: '2px',
      borderLeft: '1px solid rgba(255,255,255,0.22)',
      fontSize: '11px',
      opacity: '0.92',
    });
    badgeScrollBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.scrollToLatestNow();
    });
    badgeRoot.appendChild(badgeScrollBtn);

    badgeTraceBtn = document.createElement('span');
    badgeTraceBtn.textContent = '⚙';
    badgeTraceBtn.title = '展开/收起控制面板与 Agent Traces';
    Object.assign(badgeTraceBtn.style, {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '0 4px',
      borderLeft: '1px solid rgba(255,255,255,0.22)',
      fontSize: '12px',
      opacity: '0.92',
    });
    badgeTraceBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.setTracePanelOpen(!state.tracePanelOpen);
    });
    badgeRoot.appendChild(badgeTraceBtn);

    badgeRoot.addEventListener('mouseenter', () => {
      badgeRoot.style.opacity = '1';
    });
    badgeRoot.addEventListener('mouseleave', () => {
      badgeRoot.style.opacity = '0.84';
    });
    // v1.9 点击角标正文改为展开/收起控制面板，避免误触直接暂停自动确认
    badgeRoot.addEventListener('click', () => {
      state.setTracePanelOpen(!state.tracePanelOpen);
    });

    document.body.appendChild(badgeRoot);
  }

  // ==================== 6.5 浏览器 Tab 状态指示器 (v1.3: 标题 Emoji 前缀 + 动态 Favicon 圆点) ====================
  const TAB_STATUS_PREFIXES = {
    THINKING: '🧠 ',
    RUNNING: '🟢 ',
    QUIET_WAIT: '🟡 ',
    NEEDS_HUMAN: '🔴 ',
    STALLED: '🟠 ',
    ERROR: '⚠️ ',
    COMPLETED: '✅ ',
    PAUSED: '⏸️ ',
    IDLE: '',
  };
  const TAB_PREFIX_STRIP_RE = /^(?:(?:🧠|🟢|🟡|🔴|🟠|⚠️|✅|⏸️)\s*)+/u;
  const TAB_FAVICON_COLORS = {
    THINKING: '#8b5cf6',
    RUNNING: '#22c55e',
    QUIET_WAIT: '#eab308',
    NEEDS_HUMAN: '#ef4444',
    STALLED: '#f59e0b',
    ERROR: '#dc2626',
    COMPLETED: '#10b981',
    PAUSED: '#9ca3af',
  };

  let isUpdatingTabTitle = false;
  let isUpdatingTabFavicon = false;
  let titleObserver = null;
  let managedFaviconEl = null;
  const originalFaviconHrefs = new Map();
  const faviconDataUrlCache = Object.create(null);
  const tabIndicatorRuntime = {
    statusKey: 'IDLE',
    titlePrefix: '',
    faviconApplied: false,
    faviconError: null,
  };

  let lastAppliedScriptPrefix = '';

  function stripTabPrefix(title) {
    const s = String(title || '');
    if (lastAppliedScriptPrefix && s.startsWith(lastAppliedScriptPrefix)) {
      return s.slice(lastAppliedScriptPrefix.length);
    }
    if (!lastAppliedScriptPrefix) {
      return s;
    }
    return s.replace(TAB_PREFIX_STRIP_RE, '');
  }

  function getEffectiveTabStatusKey() {
    if (!state.enabled) return 'PAUSED';
    const lbl = watchState.statusLabel || 'IDLE';
    if (lbl === 'RUNNING') {
      const sigs = Array.isArray(watchState.runningSignals) ? watchState.runningSignals : [];
      const hasStop = sigs.includes('stop-button');
      const quietMs = Math.max(0, Date.now() - (lastContentChangeTs || pageBootAt));
      const stallLimitMs = Math.max(120, Number(state.stepRecoveryConfig?.timeoutSec) || DEFAULT_STEP_STALL_TIMEOUT_SEC) * 1000;
      if (
        sigs.includes('thinking-active') &&
        (hasStop || quietMs < QUIET_WAIT_THRESHOLD_MS) &&
        !sigs.includes('pending-confirm') &&
        !sigs.includes('unhydrated-confirm-card') &&
        !sigs.includes('sidebar-needs-input')
      ) {
        return 'THINKING';
      }
      if (!hasStop && !sigs.includes('pending-confirm') && quietMs >= stallLimitMs) {
        return 'STALLED';
      }
      if (!hasStop && quietMs >= QUIET_WAIT_THRESHOLD_MS) {
        return 'QUIET_WAIT';
      }
      return 'RUNNING';
    }
    return Object.prototype.hasOwnProperty.call(TAB_STATUS_PREFIXES, lbl) ? lbl : 'IDLE';
  }

  function buildStatusFaviconDataUrl(statusKey) {
    if (!TAB_FAVICON_COLORS[statusKey]) return null;
    if (faviconDataUrlCache[statusKey]) return faviconDataUrlCache[statusKey];
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 32;
      canvas.height = 32;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;

      // 1. 绘制 Gemini 风格四角星（蓝紫渐变）作为清晰底座
      const grad = ctx.createLinearGradient(2, 2, 24, 24);
      grad.addColorStop(0, '#4285F4');
      grad.addColorStop(0.55, '#8E75FF');
      grad.addColorStop(1, '#D96570');
      ctx.fillStyle = grad;
      ctx.beginPath();
      const cx = 13;
      const cy = 13;
      const outer = 11.5;
      const inner = 3.2;
      ctx.moveTo(cx, cy - outer);
      ctx.quadraticCurveTo(cx + inner, cy - inner, cx + outer, cy);
      ctx.quadraticCurveTo(cx + inner, cy + inner, cx, cy + outer);
      ctx.quadraticCurveTo(cx - inner, cy + inner, cx - outer, cy);
      ctx.quadraticCurveTo(cx - inner, cy - inner, cx, cy - outer);
      ctx.closePath();
      ctx.fill();

      // 2. 右下角高对比度状态圆点 + 白色描边（窄 Tab / Pinned Tab 下极易辨认）
      const dotX = 22.5;
      const dotY = 22.5;
      const dotR = 7.5;
      ctx.beginPath();
      ctx.arc(dotX, dotY, dotR + 2, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(dotX, dotY, dotR, 0, Math.PI * 2);
      ctx.fillStyle = TAB_FAVICON_COLORS[statusKey];
      ctx.fill();

      // 3. 为 COMPLETED / PAUSED 叠加微小白色符号增强辨识
      ctx.strokeStyle = '#ffffff';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (statusKey === 'COMPLETED') {
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(dotX - 3.3, dotY + 0.2);
        ctx.lineTo(dotX - 0.8, dotY + 2.8);
        ctx.lineTo(dotX + 3.6, dotY - 2.6);
        ctx.stroke();
      } else if (statusKey === 'PAUSED') {
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(dotX - 2.2, dotY - 3);
        ctx.lineTo(dotX - 2.2, dotY + 3);
        ctx.moveTo(dotX + 2.2, dotY - 3);
        ctx.lineTo(dotX + 2.2, dotY + 3);
        ctx.stroke();
      }

      const url = canvas.toDataURL('image/png');
      faviconDataUrlCache[statusKey] = url;
      return url;
    } catch (err) {
      tabIndicatorRuntime.faviconError = String(err && err.message ? err.message : err);
      return null;
    }
  }

  function restoreOriginalFavicon() {
    try {
      for (const [el, origHref] of originalFaviconHrefs.entries()) {
        if (el && el.isConnected) {
          if (origHref) el.setAttribute('href', origHref);
          else el.removeAttribute('href');
        } else {
          originalFaviconHrefs.delete(el);
        }
      }
      originalFaviconHrefs.clear();
      if (managedFaviconEl && managedFaviconEl.isConnected) {
        managedFaviconEl.remove();
      }
      managedFaviconEl = null;
      tabIndicatorRuntime.faviconApplied = false;
    } catch {}
  }

  function applyTabFavicon(statusKey) {
    if (!state.tabIndicator || !TAB_FAVICON_COLORS[statusKey]) {
      restoreOriginalFavicon();
      return;
    }
    const dataUrl = buildStatusFaviconDataUrl(statusKey);
    if (!dataUrl) {
      restoreOriginalFavicon();
      return;
    }
    try {
      const existingIcons = Array.from(document.querySelectorAll('link[rel~="icon"]')).filter(
        (el) => el !== managedFaviconEl && el.getAttribute('data-gac-favicon') !== '1'
      );
      isUpdatingTabFavicon = true;
      try {
        if (existingIcons.length > 0) {
          for (const el of existingIcons) {
            const curHref = el.getAttribute('href') || '';
            if (curHref && !curHref.startsWith('data:image/png;base64,')) {
              originalFaviconHrefs.set(el, curHref);
            }
            if (curHref !== dataUrl) {
              el.setAttribute('href', dataUrl);
            }
          }
          if (managedFaviconEl && managedFaviconEl.isConnected) {
            managedFaviconEl.remove();
            managedFaviconEl = null;
          }
        } else {
          if (!managedFaviconEl || !managedFaviconEl.isConnected) {
            managedFaviconEl = document.createElement('link');
            managedFaviconEl.rel = 'icon';
            managedFaviconEl.type = 'image/png';
            managedFaviconEl.setAttribute('data-gac-favicon', '1');
            (document.head || document.documentElement).appendChild(managedFaviconEl);
          }
          if (managedFaviconEl.getAttribute('href') !== dataUrl) {
            managedFaviconEl.setAttribute('href', dataUrl);
          }
        }
      } finally {
        isUpdatingTabFavicon = false;
      }
      tabIndicatorRuntime.faviconApplied = true;
      tabIndicatorRuntime.faviconError = null;
    } catch (err) {
      tabIndicatorRuntime.faviconApplied = false;
      tabIndicatorRuntime.faviconError = String(err && err.message ? err.message : err);
    }
  }

  function applyTabTitle(statusKey) {
    try {
      const clean = stripTabPrefix(document.title || 'Gemini');
      const prefix = state.tabIndicator ? (TAB_STATUS_PREFIXES[statusKey] || '') : '';
      const desired = prefix + clean;
      tabIndicatorRuntime.titlePrefix = prefix;
      lastAppliedScriptPrefix = prefix;
      if (document.title !== desired) {
        isUpdatingTabTitle = true;
        try {
          document.title = desired;
        } finally {
          isUpdatingTabTitle = false;
        }
      }
    } catch {}
  }

  function syncTabIndicator() {
    const statusKey = getEffectiveTabStatusKey();
    tabIndicatorRuntime.statusKey = statusKey;
    applyTabTitle(statusKey);
    applyTabFavicon(statusKey);
  }

  function restoreTabIndicator() {
    try {
      const clean = stripTabPrefix(document.title);
      if (document.title !== clean) {
        isUpdatingTabTitle = true;
        try {
          document.title = clean;
        } finally {
          isUpdatingTabTitle = false;
        }
      }
    } catch {}
    restoreOriginalFavicon();
    tabIndicatorRuntime.statusKey = 'IDLE';
    tabIndicatorRuntime.titlePrefix = '';
    lastAppliedScriptPrefix = '';
  }

  function ensureTitleObserver() {
    if (titleObserver) return;
    try {
      const head = document.head || document.documentElement;
      if (!head) return;
      titleObserver = new MutationObserver(() => {
        if (!state.tabIndicator) return;
        const statusKey = getEffectiveTabStatusKey();
        if (!isUpdatingTabTitle) {
          const expectedPrefix = TAB_STATUS_PREFIXES[statusKey] || '';
          if (expectedPrefix && !(document.title || '').startsWith(expectedPrefix)) {
            applyTabTitle(statusKey);
          }
        }
        if (!isUpdatingTabFavicon && TAB_FAVICON_COLORS[statusKey]) {
          const expectedUrl = buildStatusFaviconDataUrl(statusKey);
          const iconEls = Array.from(document.querySelectorAll('link[rel~="icon"]'));
          if (expectedUrl && (iconEls.length === 0 || iconEls.some((el) => el.getAttribute('href') !== expectedUrl))) {
            applyTabFavicon(statusKey);
          }
        }
      });
      titleObserver.observe(head, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['href'] });
    } catch {}
  }

  // ==================== 6.3 单步超时 (默认10min) 三段式自愈：刷新 -> 暂停取消 -> 发送 continue (v1.8 加固版) ====================
  function loadStepRecoveryCfg() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_STEP_RECOVERY_CFG);
      if (raw) {
        const p = JSON.parse(raw);
        return {
          enabled: p.enabled !== false,
          timeoutSec: Math.max(120, Math.min(3600, Number(p.timeoutSec) || DEFAULT_STEP_STALL_TIMEOUT_SEC)),
          continuePrompt: typeof p.continuePrompt === 'string' && p.continuePrompt.trim() ? p.continuePrompt.trim() : 'continue',
        };
      }
    } catch {}
    return { enabled: true, timeoutSec: DEFAULT_STEP_STALL_TIMEOUT_SEC, continuePrompt: 'continue' };
  }

  function loadStepRecoverySession(pathname = location.pathname) {
    const now = Date.now();
    try {
      const raw = sessionStorage.getItem(SESSION_STEP_RECOVERY_PREFIX + pathname);
      if (raw) {
        const p = JSON.parse(raw);
        if (p && typeof p === 'object') {
          return {
            pathname,
            phase: p.phase || 'NONE', // NONE | POST_RELOAD_CHECK | SEND_CONTINUE
            lastProgressHash: p.lastProgressHash || '',
            lastProgressAt: Number(p.lastProgressAt) || now,
            triggeredAt: Number(p.triggeredAt) || 0,
            baselineHash: p.baselineHash || '',
            baselineQueryCount: Math.max(0, Number(p.baselineQueryCount) || 0),
            baselineResponseCount: Math.max(0, Number(p.baselineResponseCount) || 0),
            baselinePureLen: Math.max(0, Number(p.baselinePureLen) || 0),
            recoveryCount: Math.max(0, Number(p.recoveryCount) || 0),
            lastActionAt: Number(p.lastActionAt) || 0,
            lastOutcome: p.lastOutcome || '',
          };
        }
      }
    } catch {}
    return {
      pathname,
      phase: 'NONE',
      lastProgressHash: '',
      lastProgressAt: now,
      triggeredAt: 0,
      baselineHash: '',
      baselineQueryCount: 0,
      baselineResponseCount: 0,
      baselinePureLen: 0,
      recoveryCount: 0,
      lastActionAt: 0,
      lastOutcome: '',
    };
  }

  let stepRecoveryState = loadStepRecoverySession(location.pathname);
  let stepRecoveryBusy = false;
  let stepRecoveryAttemptSeq = 0;
  let stepRecoveryStopWaitTimer = null;
  let stepRecoverySendClickTimer = null;
  let stepRecoveryVerifyTimer = null;

  function cancelPendingStepRecoveryTimers(reason = '') {
    stepRecoveryAttemptSeq += 1;
    stepRecoveryBusy = false;
    if (stepRecoveryStopWaitTimer) {
      clearTimeout(stepRecoveryStopWaitTimer);
      stepRecoveryStopWaitTimer = null;
    }
    if (stepRecoverySendClickTimer) {
      clearTimeout(stepRecoverySendClickTimer);
      stepRecoverySendClickTimer = null;
    }
    if (stepRecoveryVerifyTimer) {
      clearTimeout(stepRecoveryVerifyTimer);
      stepRecoveryVerifyTimer = null;
    }
    if (reason && stepRecoveryState && stepRecoveryState.phase !== 'NONE') {
      stepRecoveryState.phase = 'NONE';
      stepRecoveryState.lastOutcome = 'cancelled:' + reason;
      saveStepRecoverySession();
    }
  }

  function saveStepRecoverySession() {
    try {
      sessionStorage.setItem(SESSION_STEP_RECOVERY_PREFIX + stepRecoveryState.pathname, JSON.stringify(stepRecoveryState));
    } catch {}
  }

  function switchStepRecoverySession(newPath) {
    if (stepRecoveryState.pathname === newPath) return;
    cancelPendingStepRecoveryTimers('route-change');
    saveStepRecoverySession();
    stepRecoveryState = loadStepRecoverySession(newPath);
  }

  function findActiveStopButton() {
    const btns = document.querySelectorAll(
      'button[aria-label="停止回答"], button[aria-label="停止生成"], button[aria-label="停止"], button[aria-label="Stop response"], button[aria-label="Stop generating"], button[aria-label="Stop"], button.stop, input-area-v2 button[jslog^="188689;"]'
    );
    for (const b of btns) {
      if (!b.disabled && b.getAttribute('aria-disabled') !== 'true' && isElementVisible(b)) {
        return b;
      }
    }
    return null;
  }

  function findChatEditorAndSendButton(anchorEditor = null) {
    const editor =
      anchorEditor && anchorEditor.isConnected
        ? anchorEditor
        : document.querySelector('rich-textarea .ql-editor[contenteditable="true"]') ||
          document.querySelector('.text-input-field [contenteditable="true"]') ||
          document.querySelector('[role="textbox"][contenteditable="true"]') ||
          document.querySelector('rich-textarea .ql-editor');
    const container =
      (editor && editor.closest('input-area-v2, .input-area-container, form, .text-input-field')) || document;
    const sendCandidates = container.querySelectorAll(
      'button[aria-label*="发送"], button[aria-label*="Send"], button.send-button, input-area-v2 button[jslog^="173899;"]'
    );
    let sendBtn = null;
    for (const b of sendCandidates) {
      const aria = (b.getAttribute('aria-label') || '').trim();
      if (/反馈|feedback/i.test(aria)) continue;
      if (!b.disabled && b.getAttribute('aria-disabled') !== 'true' && isElementVisible(b)) {
        sendBtn = b;
        break;
      }
    }
    return { editor, sendBtn };
  }

  function acquireContinueIdempotencyLock(pathname) {
    const key = LOCK_CONTINUE_PREFIX + pathname;
    const now = Date.now();
    try {
      const prev = Number(localStorage.getItem(key) || 0);
      if (prev > 0 && now - prev < CONTINUE_IDEMPOTENCY_TTL_MS) return false;
      localStorage.setItem(key, String(now));
      return true;
    } catch {
      return true;
    }
  }

  function abortRecoveryWithCooldown(outcome, clearEditorEl = null) {
    if (clearEditorEl && clearEditorEl.isConnected) {
      try {
        clearEditorEl.textContent = '';
        clearEditorEl.dispatchEvent(new InputEvent('input', { bubbles: true, data: '', inputType: 'deleteContentBackward' }));
      } catch {}
    }
    const now = Date.now();
    stepRecoveryBusy = false;
    stepRecoveryState.phase = 'NONE';
    stepRecoveryState.lastOutcome = outcome;
    stepRecoveryState.lastActionAt = now;
    stepRecoveryState.cooldownUntilTs = now + RECOVERY_FAILURE_COOLDOWN_MS;
    saveStepRecoverySession();
  }

  function buildSemanticProgressHash(snap) {
    return [
      snap.queryCount,
      snap.responseCount,
      snap.pureAnswerLength,
      snap.runningSubagentCount || 0,
      hashString(snap.pureAnswerSnippet || ''),
      watchState.totalClickedInRun,
    ].join(':');
  }

  function evaluateStepStallRecovery(snap, signals) {
    // 先执行唤醒与时间记账，确保睡眠/冻结刚恢复时先扣减休眠空洞并立起 wakeReloadGraceUntilTs 护栏
    accumulateTraceDurations(getEffectiveTabStatusKey());

    const cfg = state.stepRecoveryConfig;
    if (!cfg || !cfg.enabled || !state.enabled || !watchState.isConversationPage || !watchState.isLeaderTab) {
      if (stepRecoveryBusy) cancelPendingStepRecoveryTimers('disabled-or-not-leader');
      return;
    }
    if (stepRecoveryBusy) return;

    const now = Date.now();
    const targetPath = currentPath;
    const progressHash = buildSemanticProgressHash(snap);

    // 1) 阶段二/三：刷新回来后的续接执行（兼容 POST_RELOAD_CHECK 与异常中断遗留的 SEND_CONTINUE）
    if (stepRecoveryState.phase === 'POST_RELOAD_CHECK' || stepRecoveryState.phase === 'SEND_CONTINUE') {
      if (stepRecoveryState.pathname !== targetPath) {
        cancelPendingStepRecoveryTimers('pathname-mismatch');
        return;
      }
      // 严守恢复次数上限（防止跨阶段超限，耗尽后直接标记 STALLED 并停止后台盲刷）
      if (stepRecoveryState.recoveryCount >= MAX_STEP_RECOVERIES_PER_RUN) {
        stepRecoveryState.phase = 'NONE';
        stepRecoveryState.lastOutcome = 'aborted-max-recoveries';
        saveStepRecoverySession();
        watchState.statusLabel = 'STALLED';
        watchState.active = false;
        clearRefreshTimer();
        saveWatchSession(targetPath, watchState);
        emitLowNoiseNotification('STALLED', snap, '单步超时自愈已达上限 (' + MAX_STEP_RECOVERIES_PER_RUN + ' 次)');
        updateGlobalTabRegistry('STALLED', snap);
        renderBadgeText();
        return;
      }
      // 等待刷新后至少 12s 且会话 DOM 真正水合完成
      if (now - pageBootAt < 12000 || !watchState.isHydrated) return;
      if (now < wakeReloadGraceUntilTs || navigator.onLine === false) return;
      if (hasUnsentUserDraft() || isUserActivelyTypingOrInteracting()) {
        stepRecoveryState.phase = 'NONE';
        stepRecoveryState.lastOutcome = 'aborted-user-active';
        saveStepRecoverySession();
        return;
      }

      // 若刷新后已完结，或语义进展（回复轮次增加、纯正文实质增长 >=30 字、出现完成底栏）已发生，则中止自愈
      const semanticallyProgressed =
        (stepRecoveryState.baselineQueryCount > 0 && snap.queryCount > stepRecoveryState.baselineQueryCount) ||
        (stepRecoveryState.baselineResponseCount > 0 && snap.responseCount > stepRecoveryState.baselineResponseCount) ||
        (snap.pureAnswerLength >= (stepRecoveryState.baselinePureLen || 0) + 30) ||
        snap.hasGoalFooter ||
        snap.hasCompletedFooter;
      if (watchState.statusLabel === 'COMPLETED' || snap.sidebarBadgeState === 'UNREAD_DONE' || semanticallyProgressed) {
        stepRecoveryState.phase = 'NONE';
        stepRecoveryState.lastProgressHash = progressHash;
        stepRecoveryState.lastProgressAt = now;
        stepRecoveryState.lastOutcome = 'recovered-after-reload';
        saveStepRecoverySession();
        recordTraceEvent('step-recovery', '✅ 刷新后已恢复/完结', '无需中断重发');
        return;
      }
      // 若发现待点确认卡，交给自动确认处理
      if (findConfirmButtons().length > 0) {
        stepRecoveryState.phase = 'NONE';
        stepRecoveryState.lastProgressAt = now;
        stepRecoveryState.lastOutcome = 'confirm-button-found-after-reload';
        saveStepRecoverySession();
        recordTraceEvent('step-recovery', '⚡ 刷新后发现确认卡', '交由自动确认处理');
        return;
      }

      const stopBtn = findActiveStopButton();
      // 必须仍处于活跃运行或曾明确处于本次运行任务中，防止从普通 IDLE 历史页误发 continue
      const stillStuckRunning = !!(stopBtn || signals.length > 0 || watchState.active || watchState.hadSubstantiveRun);
      if (!stillStuckRunning) {
        stepRecoveryState.phase = 'NONE';
        stepRecoveryState.lastOutcome = 'aborted-not-running';
        saveStepRecoverySession();
        return;
      }

      const myAttemptId = ++stepRecoveryAttemptSeq;
      const isAttemptStillValid = () =>
        stepRecoveryAttemptSeq === myAttemptId &&
        state.enabled &&
        state.stepRecoveryConfig?.enabled &&
        loadStepRecoveryCfg().enabled &&
        location.pathname === targetPath &&
        currentPath === targetPath &&
        stepRecoveryState.pathname === targetPath &&
        watchState.isLeaderTab &&
        navigator.onLine !== false &&
        !isUserActivelyTypingOrInteracting();

      stepRecoveryBusy = true;
      if (stopBtn && stepRecoveryState.phase === 'POST_RELOAD_CHECK') {
        recordTraceEvent('step-recovery', '⏹️ 单步超时自愈 第2步', '暂停/取消卡死任务');
        dispatchRobustClick(stopBtn);
      } else {
        recordTraceEvent('step-recovery', '⏹️ 单步超时自愈 第2步', '准备续发 continue');
      }
      stepRecoveryState.phase = 'SEND_CONTINUE';
      stepRecoveryState.lastActionAt = now;
      saveStepRecoverySession();

      // v1.10: Stop 后置条件轮询（最多 9s，3s 处允许幂等补点一次）-> 幂等锁 -> 注入 -> 渐进 4.5s 发送校验
      const stopStartTs = Date.now();
      let retriedStop = false;
      const waitStopSettled = () => {
        stepRecoveryStopWaitTimer = null;
        if (!isAttemptStillValid() || hasUnsentUserDraft()) {
          cancelPendingStepRecoveryTimers('aborted-before-inject');
          return;
        }
        const lingeringStop = findActiveStopButton();
        if (lingeringStop) {
          const elapsed = Date.now() - stopStartTs;
          if (!retriedStop && elapsed >= 3000) {
            retriedStop = true;
            try { dispatchRobustClick(lingeringStop, { fallbackPointer: true }); } catch {}
          }
          if (elapsed < 9000) {
            stepRecoveryStopWaitTimer = setTimeout(waitStopSettled, 500);
            return;
          }
          abortRecoveryWithCooldown('send-failed:stop-not-confirmed');
          recordTraceEvent('step-recovery', '⚠️ 停止按钮未确认消失', '冷却 120s 避免重复发送');
          renderBadgeText();
          return;
        }

        if (!acquireContinueIdempotencyLock(targetPath)) {
          abortRecoveryWithCooldown('skipped-continue-idempotency-lock');
          return;
        }

        const promptText = (cfg.continuePrompt || 'continue').trim();
        const preSendQueryCount = document.querySelectorAll('user-query').length || snap.queryCount || 0;
        const { editor } = findChatEditorAndSendButton();
        if (!editor || !editor.isConnected) {
          abortRecoveryWithCooldown('send-failed:editor-not-found');
          return;
        }

        try {
          editor.focus();
          const sel = window.getSelection();
          if (sel) {
            const range = document.createRange();
            range.selectNodeContents(editor);
            sel.removeAllRanges();
            sel.addRange(range);
          }
          let inserted = false;
          try { inserted = document.execCommand('insertText', false, promptText); } catch {}
          if (!inserted || (editor.textContent || '').trim() !== promptText) {
            editor.textContent = promptText;
            editor.dispatchEvent(new InputEvent('input', { bubbles: true, data: promptText, inputType: 'insertText' }));
          }
        } catch (e) {
          abortRecoveryWithCooldown('send-failed:inject-error', editor);
          return;
        }

        stepRecoverySendClickTimer = setTimeout(() => {
          stepRecoverySendClickTimer = null;
          if (!isAttemptStillValid() || !editor.isConnected) {
            cancelPendingStepRecoveryTimers('aborted-before-send-click');
            return;
          }
          const currentDraft = (editor.textContent || '').replace(/\u200b/g, '').trim();
          if (currentDraft !== promptText) {
            cancelPendingStepRecoveryTimers('draft-modified-by-user');
            return;
          }
          const { sendBtn } = findChatEditorAndSendButton(editor);
          if (!sendBtn) {
            abortRecoveryWithCooldown('send-failed:no-enabled-send-button', editor);
            recordTraceEvent('step-recovery', '⚠️ 自动发送 continue 失败', '发送按钮不可用（冷却 120s）');
            renderBadgeText();
            return;
          }

          // 非幂等发送动作默认仅单次原生 .click()
          dispatchRobustClick(sendBtn, { fallbackPointer: false });

          const verifyDeadline = Date.now() + 4500;
          const pollSendVerify = () => {
            stepRecoveryVerifyTimer = null;
            if (!isAttemptStillValid()) {
              cancelPendingStepRecoveryTimers('aborted-during-send-verify');
              return;
            }
            const afterDraft = editor.isConnected ? (editor.textContent || '').replace(/\u200b/g, '').trim() : '';
            const afterQueryCount = document.querySelectorAll('user-query').length;
            const sendVerified = afterQueryCount > preSendQueryCount || afterDraft.length === 0 || !!findActiveStopButton();
            if (sendVerified) {
              stepRecoveryBusy = false;
              const doneTs = Date.now();
              stepRecoveryState.phase = 'NONE';
              stepRecoveryState.lastActionAt = doneTs;
              stepRecoveryState.lastProgressAt = doneTs;
              stepRecoveryState.lastProgressHash = '';
              stepRecoveryState.recoveryCount += 1;
              stepRecoveryState.lastOutcome = 'sent-continue:verified';
              watchState.active = true;
              watchState.hadSubstantiveRun = true;
              watchState.step = 0;
              watchState.unchangedRefreshStreak = 0;
              watchState.statusLabel = 'RUNNING';
              saveWatchSession(targetPath, watchState);
              recordTraceEvent('step-recovery', '▶️ 单步超时自愈 第3步', '已确认发送 continue (#' + stepRecoveryState.recoveryCount + ')');
              saveStepRecoverySession();
              renderBadgeText();
              return;
            }
            if (Date.now() < verifyDeadline) {
              stepRecoveryVerifyTimer = setTimeout(pollSendVerify, 500);
              return;
            }
            abortRecoveryWithCooldown('send-failed:unverified-submission', editor);
            recordTraceEvent('step-recovery', '⚠️ 自动发送 continue 超时未确认', '已清空草稿并冷却 120s');
            renderBadgeText();
          };
          stepRecoveryVerifyTimer = setTimeout(pollSendVerify, 600);
        }, 600);
      };
      stepRecoveryStopWaitTimer = setTimeout(waitStopSettled, stopBtn ? 1000 : 500);
      return;
    }

    // 2) 非运行态归零单步计时，不触发超时
    if (watchState.statusLabel !== 'RUNNING' || !watchState.active) {
      stepRecoveryState.lastProgressHash = progressHash;
      stepRecoveryState.lastProgressAt = now;
      stepRecoveryState.recoveryCount = 0;
      return;
    }

    // 若语义进度有变化，刷新单步进度时间
    if (!stepRecoveryState.lastProgressHash || progressHash !== stepRecoveryState.lastProgressHash) {
      stepRecoveryState.lastProgressHash = progressHash;
      stepRecoveryState.lastProgressAt = now;
      saveStepRecoverySession();
      return;
    }

    // 3) 阶段一：单步无进展超过阈值 (默认 10 分钟 = 600s) -> 先刷新页面
    const timeoutMs = (cfg.timeoutSec || DEFAULT_STEP_STALL_TIMEOUT_SEC) * 1000;
    const stepStalledMs = Math.max(0, now - (stepRecoveryState.lastProgressAt || now));
    if (
      stepStalledMs >= timeoutMs &&
      stepRecoveryState.recoveryCount < MAX_STEP_RECOVERIES_PER_RUN &&
      now >= wakeReloadGraceUntilTs &&
      now >= (stepRecoveryState.cooldownUntilTs || 0) &&
      navigator.onLine !== false &&
      !hasUnsentUserDraft() &&
      !isForegroundReadingOrActive() &&
      findConfirmButtons().length === 0
    ) {
      stepRecoveryState.phase = 'POST_RELOAD_CHECK';
      stepRecoveryState.triggeredAt = now;
      stepRecoveryState.baselineHash = snap.contentHash;
      stepRecoveryState.baselineQueryCount = snap.queryCount;
      stepRecoveryState.baselineResponseCount = snap.responseCount;
      stepRecoveryState.baselinePureLen = snap.pureAnswerLength;
      stepRecoveryState.lastActionAt = now;
      stepRecoveryState.lastOutcome = 'reloading-for-recovery';
      saveStepRecoverySession();

      recordTraceEvent('step-recovery', '🚨 单步超时 (> ' + Math.round(timeoutMs / 60000) + 'm) 第1步', '刷新页面后执行取消并 continue');
      saveTraceSession();
      watchState.refreshCount += 1;
      watchState.lastRefreshAt = new Date().toISOString();
      watchState.scrollPending = true;
      watchState.deferredScrollUntilVisible = !!document.hidden;
      saveWatchSession(targetPath, watchState);
      location.reload();
    }
  }

  function syncDomTelemetryDataset() {
    try {
      const root = document.documentElement;
      if (!root || !root.dataset || typeof state === 'undefined' || !state) return;
      root.dataset.gacVersion = String(state.version || '');
      root.dataset.gacClicks = String(state.clickedCount || 0);
      root.dataset.gacRunClicks = String((typeof watchState !== 'undefined' && watchState?.totalClickedInRun) || 0);
      root.dataset.gacPendingClicks = String((typeof bgEngineStats !== 'undefined' && bgEngineStats?.pendingHiddenClicks) || 0);
      root.dataset.gacStatus = String((typeof watchState !== 'undefined' && watchState?.statusLabel) || '');
      root.dataset.gacDangerBlocked = String(lastDangerBlockedCount || 0);
      root.dataset.gacEnabled = state.enabled ? '1' : '0';
      root.dataset.gacBlockDanger = state.blockDanger ? '1' : '0';
      root.dataset.gacLastClickAt = state.lastClickedAt || '';
    } catch {}
  }

  function renderBadgeText() {
    syncDomTelemetryDataset();
    accumulateTraceDurations(getEffectiveTabStatusKey());
    syncTabIndicator();
    ensureStatusBadge();
    if (!badgeTextNode || !state.badgeVisible) return;

    if (!state.enabled) {
      badgeTextNode.textContent = '自动确认: 已暂停 (点击开启)';
      badgeRoot.style.backgroundColor = 'rgba(95, 99, 104, 0.85)';
      return;
    }

    const modeTag =
      defaultsState.currentConversationMode === 'TASK'
        ? 'Task'
        : defaultsState.currentConversationMode === 'CHAT'
          ? 'Chat'
          : '';
    const modelShort = defaultsState.detectedEffortText ? defaultsState.detectedEffortText.replace(/\s+/g, '') : '';
    const modelSuffix = modelShort ? '·' + modelShort : (defaultsState.isHighEffortInChat ? '·High' : '');
    const modePrefix = modeTag ? '[' + modeTag + modelSuffix + '] ' : (modelShort ? '[' + modelShort + '] ' : '');
    const issuePrefix = watchState.detectedIssue ? watchState.detectedIssue + ' · ' : '';
    const effectiveKey = getEffectiveTabStatusKey();

    if (effectiveKey === 'NEEDS_HUMAN') {
      badgeTextNode.textContent = modePrefix + issuePrefix + '🔴 需人工接管 · 已点 ' + watchState.totalClickedInRun;
      badgeRoot.style.backgroundColor = 'rgba(180, 40, 35, 0.9)';
    } else if (effectiveKey === 'ERROR') {
      const errLabel =
        watchState.terminalErrorKind === 'DELAY'
          ? '⚠️ 响应延迟中断'
          : watchState.terminalErrorKind === 'INTERRUPTED'
            ? '⚠️ 响应已中断'
            : '⚠️ 请求异常中断';
      badgeTextNode.textContent = modePrefix + issuePrefix + errLabel + ' · 点' + watchState.totalClickedInRun;
      badgeRoot.style.backgroundColor = 'rgba(185, 28, 28, 0.92)';
    } else if (effectiveKey === 'STALLED') {
      const traceSnap = computeTraceStatsSnapshot();
      badgeTextNode.textContent =
        modePrefix +
        issuePrefix +
        '🟠 疑似卡死 · 静默 ' +
        traceSnap.quietText +
        ' · 刷' +
        watchState.refreshCount;
      badgeRoot.style.backgroundColor = 'rgba(180, 83, 9, 0.92)';
      renderTracePanel(traceSnap);
      return;
    } else if (effectiveKey === 'QUIET_WAIT') {
      const traceSnap = computeTraceStatsSnapshot();
      badgeTextNode.textContent =
        modePrefix +
        issuePrefix +
        '🟡 静默等待 ' +
        traceSnap.totalElapsedText +
        ' · 等 ' +
        traceSnap.quietText +
        ' · 点' +
        watchState.totalClickedInRun;
      badgeRoot.style.backgroundColor = 'rgba(161, 98, 7, 0.88)';
      renderTracePanel(traceSnap);
      return;
    } else if (effectiveKey === 'THINKING' || effectiveKey === 'RUNNING') {
      const isThinkingNow = effectiveKey === 'THINKING';
      const traceSnap = computeTraceStatsSnapshot();
      const quietTag = traceSnap.quietMs >= 15000 ? ' · 等 ' + traceSnap.quietText : '';
      badgeTextNode.textContent =
        modePrefix +
        issuePrefix +
        (isThinkingNow ? '🧠 深入思考 ' : '🟢 运行中 ') +
        traceSnap.totalElapsedText +
        quietTag +
        ' · 点' +
        watchState.totalClickedInRun;
      badgeRoot.style.backgroundColor = isThinkingNow ? 'rgba(109, 40, 217, 0.92)' : 'rgba(25, 103, 210, 0.9)';
      renderTracePanel(traceSnap);
      return;
    } else if (effectiveKey === 'COMPLETED') {
      const traceSnap = computeTraceStatsSnapshot();
      badgeTextNode.textContent = modePrefix + issuePrefix + '✅ 已完成 ' + traceSnap.totalElapsedText + ' · 共点 ' + watchState.totalClickedInRun;
      badgeRoot.style.backgroundColor = 'rgba(19, 115, 51, 0.9)';
      renderTracePanel(traceSnap);
      return;
    } else {
      badgeTextNode.textContent = modePrefix + issuePrefix + '待命 v' + state.version + ' · 已点 ' + state.clickedCount;
      badgeRoot.style.backgroundColor = 'rgba(28, 29, 33, 0.84)';
    }
    renderTracePanel();
  }

  // ==================== 7. 低抖动自动刷新与防抖完结状态机 ====================

  let currentPath = location.pathname;
  const restored = loadWatchSession(currentPath);

  const watchState = {
    tabId,
    isLeaderTab: true,
    pathname: currentPath,
    isConversationPage: isConversationPage(currentPath),
    isHydrated: false,
    statusLabel: restored.completedLatch?.statusLabel || restored.statusLabel || (restored.active ? 'RUNNING' : 'IDLE'),
    terminalErrorKind: restored.completedLatch?.terminalErrorKind || '',
    completedLatch: restored.completedLatch || null,
    detectedIssue: '',
    isTaskRunning: false,
    runningSignals: [],
    humanBlockers: [],
    active: restored.completedLatch ? false : restored.active,
    hadSubstantiveRun: restored.hadSubstantiveRun,
    step: restored.step,
    refreshCount: restored.refreshCount,
    unchangedRefreshStreak: restored.unchangedRefreshStreak,
    lastRefreshContentHash: restored.lastRefreshContentHash,
    lastResponseCount: restored.lastResponseCount,
    lastPureLength: restored.lastPureLength,
    lastFastHealReloadTs: restored.lastFastHealReloadTs,
    totalClickedInRun: restored.totalClickedInRun,
    runStartedAt: restored.runStartedAt,
    lastRefreshAt: restored.lastRefreshAt,
    nextRefreshAt: null,
    nextDelaySec: null,
    scrollPending: restored.scrollPending,
    deferredScrollUntilVisible: restored.deferredScrollUntilVisible,
    lastScrollAt: null,
    lastEvent: null,
  };

  let refreshTimer = null;
  let nextRefreshTs = 0;
  let idleSinceTs = 0;
  let lastClickTs = 0;
  let unhydratedConfirmSinceTs = 0;

  function clearRefreshTimer() {
    if (refreshTimer) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
    nextRefreshTs = 0;
    watchState.nextRefreshAt = null;
    watchState.nextDelaySec = null;
  }

  function deferRefreshBy(sec, reason) {
    if (refreshTimer) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
    nextRefreshTs = Date.now() + sec * 1000;
    watchState.nextDelaySec = sec;
    watchState.nextRefreshAt = new Date(nextRefreshTs).toISOString();
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      maybeTriggerRefresh();
    }, sec * 1000);
    console.log('[Gemini Auto-Confirm v1.2] refresh deferred by ' + sec + 's (' + reason + ')');
  }

  function scheduleExponentialRefresh() {
    try { if (localStorage.getItem(STORAGE_KEY_AUTO_REFRESH) === '0') { clearRefreshTimer(); return; } } catch {}
    if (!state.autoRefresh || !watchState.active || !watchState.isConversationPage || !watchState.isLeaderTab) {
      clearRefreshTimer();
      return;
    }
    if (nextRefreshTs > 0) return;

    const delaySec = computeDelaySec(watchState.step, state.refreshConfig, true);
    nextRefreshTs = Date.now() + delaySec * 1000;
    watchState.nextDelaySec = delaySec;
    watchState.nextRefreshAt = new Date(nextRefreshTs).toISOString();

    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      maybeTriggerRefresh();
    }, delaySec * 1000);
  }

  function maybeTriggerRefresh() {
    try { if (localStorage.getItem(STORAGE_KEY_AUTO_REFRESH) === '0') { clearRefreshTimer(); return; } } catch {}
    watchState.isLeaderTab = acquireOrCheckLeader(currentPath);
    if (!state.autoRefresh || !watchState.active || !watchState.isConversationPage || !watchState.isLeaderTab) {
      clearRefreshTimer();
      return;
    }
    if (nextRefreshTs <= 0 || Date.now() < nextRefreshTs - 500) return;

    const snap = inspectConversationContent();
    const signals = detectRunningSignals(snap);
    const blockers = detectHumanTakeoverBlockers();

    watchState.runningSignals = signals;
    watchState.humanBlockers = blockers;
    watchState.isTaskRunning = signals.length > 0;

    if (blockers.length > 0) {
      clearRefreshTimer();
      watchState.statusLabel = 'NEEDS_HUMAN';
      emitLowNoiseNotification('NEEDS_HUMAN', snap, blockers.join(','));
      renderBadgeText();
      return;
    }

    if (snap.hasTerminalError || watchState.completedLatch || (!watchState.isTaskRunning && isTrulyCompletedResponse(snap, signals))) {
      clearRefreshTimer();
      return;
    }

    // 减抖动核心 0 (v1.2 硬性最小刷新时间)：距离页面加载或上次刷新不足 minIntervalSec (默认 120s) 时，严禁刷新
    const minIntervalMs = Math.max(60, Number(state.refreshConfig.minIntervalSec) || 120) * 1000;
    const lastReloadTs = watchState.lastRefreshAt ? Date.parse(watchState.lastRefreshAt) || 0 : 0;
    const elapsedSinceBootOrReload = Math.min(
      Date.now() - pageBootAt,
      lastReloadTs > 0 ? Date.now() - lastReloadTs : Infinity
    );
    if (elapsedSinceBootOrReload < minIntervalMs) {
      const waitRemainSec = Math.max(15, Math.ceil((minIntervalMs - elapsedSinceBootOrReload) / 1000));
      deferRefreshBy(waitRemainSec, 'min-refresh-interval-floor');
      renderBadgeText();
      return;
    }

    // 减抖动核心 1：过去 suppressWhileStreamingSec (默认 45s) 内流式回复仍在增长，顺延不强刷
    const suppressMs = (state.refreshConfig.suppressWhileStreamingSec || 45) * 1000;
    if (snap.msSinceContentChange < suppressMs && !snap.hasUnhydratedConfirmCard) {
      deferRefreshBy(30, 'stream-actively-growing');
      renderBadgeText();
      return;
    }

    // 减抖动核心 1.5 (v1.5 睡眠/冻结唤醒护栏)：刚从睡眠/冻结唤醒 8s 内禁止立即刷新，等待网络与 WebSocket 恢复
    if (Date.now() < wakeReloadGraceUntilTs) {
      deferRefreshBy(Math.max(10, Math.ceil((wakeReloadGraceUntilTs - Date.now()) / 1000)), 'wake-network-grace');
      renderBadgeText();
      return;
    }

    // 减抖动核心 2：5 重护栏（用户最近 45s 有真实操作/选中文本/草稿/刚点过按钮 30s 内绝不刷）
    const sinceClick = Date.now() - lastClickTs;
    if (
      sinceClick < POST_CLICK_COOLDOWN_MS ||
      signals.includes('pending-confirm') ||
      hasUnsentUserDraft() ||
      isForegroundReadingOrActive() ||
      navigator.onLine === false
    ) {
      deferRefreshBy(30, isForegroundReadingOrActive() ? 'user-active-guard' : 'safety-guard-active');
      renderBadgeText();
      return;
    }

    // v1.14 减抖动核心 3：真卡死封顶判断——不再因陈旧 sidebar-in-progress 无限清零 unchangedRefreshStreak！
    // 若存在侧边栏活跃标记且有真实 stop 按钮，允许最多 maxStallRefreshes + 1 次无变化刷新；否则严格按 maxStallRefreshes 封顶停刷
    const serverExplicitlyActive = (snap.sidebarBadgeState === 'IN_PROGRESS' || snap.sidebarBadgeState === 'NEEDS_INPUT') && signals.includes('stop-button');
    if (watchState.lastRefreshContentHash && watchState.lastRefreshContentHash === snap.contentHash) {
      watchState.unchangedRefreshStreak += 1;
    } else {
      watchState.unchangedRefreshStreak = 0;
    }
    watchState.lastRefreshContentHash = snap.contentHash;

    const baseMaxStall = state.refreshConfig.maxStallRefreshes || 3;
    const effectiveMaxStall = serverExplicitlyActive ? baseMaxStall + 1 : baseMaxStall;
    if (watchState.unchangedRefreshStreak >= effectiveMaxStall) {
      watchState.statusLabel = 'STALLED';
      watchState.active = false;
      clearRefreshTimer();
      saveWatchSession(watchState.pathname, watchState);
      emitLowNoiseNotification('STALLED', snap, '连续刷新 ' + watchState.unchangedRefreshStreak + ' 次无新内容输出');
      updateGlobalTabRegistry('STALLED', snap);
      renderBadgeText();
      return;
    }

    recordTraceEvent('refresh', '🔄 触发后台自动刷新 #' + (watchState.refreshCount + 1), (document.hidden ? '后台' : '前台') + ' · step=' + (watchState.step + 1));
    saveTraceSession();
    watchState.step += 1;
    watchState.refreshCount += 1;
    watchState.lastRefreshAt = new Date().toISOString();
    watchState.scrollPending = true;
    watchState.deferredScrollUntilVisible = !!document.hidden;
    saveWatchSession(watchState.pathname, watchState);

    location.reload();
  }

  function handleRouteChange(newPath) {
    if (newPath === currentPath) return;
    releaseLeaderIfOwned(currentPath);
    currentPath = newPath;
    if (typeof resetConfirmQueueState === 'function') resetConfirmQueueState('route-change');
    actionLedger.clear();
    loadLedgerFromStorage(newPath);
    recentClickTimestamps.length = 0;
    clearRefreshTimer();
    stopScrollLoop(false);
    idleSinceTs = 0;
    unhydratedConfirmSinceTs = 0;
    lastObservedContentHash = '';
    lastContentChangeTs = Date.now();

    userPausedAutoFollow = false;
    if (isAppRootPage(newPath)) {
      zeroStateEnteredAt = Date.now();
      autoTaskAppliedForCurrentZeroState = false;
      autoModeAppliedForCurrentZeroState = false;
      autoNeonAppliedForCurrentZeroState = false;
      autoModelAppliedForCurrentZeroState = false;
      userManuallyChoseChatMode = false;
      userManuallyChoseMode = false;
      userManuallyChoseEffort = false;
      userManuallyChoseModel = false;
      effortCheckedPaths.clear();
    }

    const s = loadWatchSession(newPath);
    switchTraceSession(newPath);
    switchStepRecoverySession(newPath);
    sawServerActiveForCurrentConv = false;
    remoteDoneConfirmStreak = 0;
    watchState.pathname = newPath;
    watchState.isConversationPage = isConversationPage(newPath);
    watchState.isLeaderTab = acquireOrCheckLeader(newPath);
    watchState.completedLatch = s.completedLatch || null;
    watchState.terminalErrorKind = s.completedLatch?.terminalErrorKind || '';
    watchState.statusLabel = s.completedLatch?.statusLabel || s.statusLabel || (s.active ? 'RUNNING' : 'IDLE');
    watchState.active = s.completedLatch ? false : s.active;
    watchState.hadSubstantiveRun = s.hadSubstantiveRun;
    watchState.step = s.step;
    watchState.refreshCount = s.refreshCount;
    watchState.unchangedRefreshStreak = s.unchangedRefreshStreak;
    watchState.lastRefreshContentHash = s.lastRefreshContentHash;
    watchState.lastResponseCount = s.lastResponseCount;
    watchState.lastPureLength = s.lastPureLength;
    watchState.lastFastHealReloadTs = s.lastFastHealReloadTs;
    watchState.totalClickedInRun = s.totalClickedInRun;
    watchState.runStartedAt = s.runStartedAt;
    watchState.lastRefreshAt = s.lastRefreshAt;
    watchState.scrollPending = s.scrollPending;
    watchState.deferredScrollUntilVisible = s.deferredScrollUntilVisible;

    if (watchState.scrollPending && watchState.isConversationPage && watchState.active && watchState.statusLabel === 'RUNNING') {
      startPostRefreshScroll();
    } else if (watchState.scrollPending && (!watchState.active || watchState.statusLabel !== 'RUNNING')) {
      stopScrollLoop(true);
    }
    scheduleEnsureDefaults(200);
    evaluateWatchState();
  }

  function evaluateWatchState() {
    if (location.pathname !== currentPath) {
      handleRouteChange(location.pathname);
      return;
    }

    watchState.isConversationPage = isConversationPage(currentPath);
    watchState.isHydrated = isConversationHydrated();
    watchState.isLeaderTab = acquireOrCheckLeader(currentPath);

    inspectCurrentModeAndEffort();
    const snap = inspectConversationContent();
    const signals = detectRunningSignals(snap);
    const blockers = detectHumanTakeoverBlockers();

    watchState.detectedIssue = snap.detectedIssue;
    watchState.runningSignals = signals;
    watchState.humanBlockers = blockers;
    watchState.isTaskRunning = signals.length > 0;

    if (!watchState.isConversationPage) {
      clearRefreshTimer();
      renderBadgeText();
      return;
    }

    const now = Date.now();

    // 仅当页面已完成初始水合 (>25s) 且内容哈希相比上次刷新前真正发生了实质新增长时，才将退避步长归零；
    // 修复旧版在每次 reload 水合期间因 pureAnswerLength 从 0 变大而误把 step 重置为 0 导致刷新过于频繁的问题
    const pastInitialHydration = now - pageBootAt > 25000;
    const isGenuineNewProgress =
      pastInitialHydration &&
      snap.contentHash !== watchState.lastRefreshContentHash &&
      ((watchState.lastResponseCount > 0 && snap.responseCount > watchState.lastResponseCount) ||
       (watchState.lastPureLength > 0 && snap.pureAnswerLength > watchState.lastPureLength + 60));
    if (isGenuineNewProgress) {
      if (watchState.step > 0 || watchState.unchangedRefreshStreak > 0) {
        watchState.step = 0;
        watchState.unchangedRefreshStreak = 0;
        clearRefreshTimer();
      }
    }
    if (pastInitialHydration || watchState.lastResponseCount === 0) {
      watchState.lastResponseCount = snap.responseCount;
      watchState.lastPureLength = snap.pureAnswerLength;
    }

    if (blockers.length > 0) {
      watchState.statusLabel = 'NEEDS_HUMAN';
      clearRefreshTimer();
      emitLowNoiseNotification('NEEDS_HUMAN', snap, blockers.join(','));
      updateGlobalTabRegistry('NEEDS_HUMAN', snap);
      renderBadgeText();
      return;
    }

    // 快刷自愈机制：后台 Tab 出现未水合的确认卡片占位符 (.attachment-container.action-card.pending) 或侧边栏显示需要输入但 DOM 尚未挂载确认按钮
    const needsConfirmHydrationReload =
      snap.hasUnhydratedConfirmCard ||
      (snap.sidebarBadgeState === 'NEEDS_INPUT' &&
        findConfirmButtons().length === 0 &&
        (snap.hasPendingRequestNode || snap.lastRespIsConfirmOnly || snap.hasAnimatedFooter));

    if (needsConfirmHydrationReload) {
      if (!isTabActivelyFocused()) {
        nudgeUnhydratedConfirmCards();
      }
      const fastReloadWaitMs = document.hidden ? UNHYDRATED_CONFIRM_FAST_RELOAD_MS : UNHYDRATED_CONFIRM_VISIBLE_RELOAD_MS;
      if (unhydratedConfirmSinceTs === 0) {
        unhydratedConfirmSinceTs = now;
      } else if (
        state.autoRefresh &&
        watchState.isLeaderTab &&
        now - unhydratedConfirmSinceTs >= fastReloadWaitMs &&
        now - pageBootAt >= UNHYDRATED_BOOT_FLOOR_MS &&
        now - lastClickTs >= POST_CLICK_COOLDOWN_MS &&
        now - (watchState.lastFastHealReloadTs || 0) >= UNHYDRATED_RELOAD_COOLDOWN_MS &&
        !hasUnsentUserDraft() &&
        !isForegroundReadingOrActive() &&
        navigator.onLine !== false
      ) {
        console.log('[Gemini Auto-Confirm v1.2] fast-healing unhydrated confirmation card via reload');
        watchState.active = true;
        watchState.hadSubstantiveRun = true;
        watchState.step = 0;
        watchState.unchangedRefreshStreak = 0;
        watchState.lastFastHealReloadTs = now;
        watchState.refreshCount += 1;
        watchState.lastRefreshAt = new Date().toISOString();
        watchState.scrollPending = true;
        watchState.deferredScrollUntilVisible = !!document.hidden;
        saveWatchSession(currentPath, watchState);
        location.reload();
        return;
      }
    } else {
      unhydratedConfirmSinceTs = 0;
    }

    const hasHardActiveLocalSignal =
      signals.includes('stop-button') ||
      signals.includes('pending-request') ||
      signals.includes('pending-confirm') ||
      signals.includes('unhydrated-confirm-card') ||
      signals.includes('subagents-running') ||
      signals.includes('subagents-blocked') ||
      signals.includes('awaiting-first-response') ||
      signals.includes('awaiting-next-response');

    // ==================== v1.14/v1.17 终态迟滞锁 (Completion / Error Latch) —— 防假跳变，同时支持 Swarm 新确认点击立即解锁 ====================
    if (watchState.completedLatch) {
      const latch = watchState.completedLatch;
      const hasActiveConfirmWork =
        activeVerifyPolls.size > 0 ||
        confirmQueueDraining ||
        confirmClickQueue.length > 0 ||
        (lastClickTs > (latch.latchedAt || 0));
      const shouldUnlock =
        hasHardActiveLocalSignal ||
        hasActiveConfirmWork ||
        (snap.thinkingIsActive && !snap.hasCompleteResponseFooter) ||
        snap.queryCount > (latch.queryCount || 0) ||
        snap.responseCount > (latch.responseCount || 0) ||
        snap.pureAnswerLength > (latch.pureAnswerLength || 0) + 24 ||
        (lastTrustedUserSubmitTs > (latch.latchedAt || 0));
      if (shouldUnlock) {
        watchState.completedLatch = null;
        watchState.terminalErrorKind = '';
      } else {
        watchState.active = false;
        watchState.isTaskRunning = false;
        watchState.runningSignals = [];
        watchState.statusLabel = latch.statusLabel || 'COMPLETED';
        watchState.terminalErrorKind = latch.terminalErrorKind || '';
        idleSinceTs = 0;
        clearRefreshTimer();
        renderBadgeText();
        return;
      }
    }

    const commitTerminalLatch = (finalStatus, reason = '', errKind = '') => {
      const prevStatus = watchState.statusLabel;
      const didRun = watchState.hadSubstantiveRun || watchState.active || sawServerActiveForCurrentConv;
      watchState.active = false;
      watchState.hadSubstantiveRun = false;
      sawServerActiveForCurrentConv = false;
      remoteDoneConfirmStreak = 0;
      watchState.step = 0;
      watchState.unchangedRefreshStreak = 0;
      watchState.statusLabel = finalStatus;
      watchState.terminalErrorKind = errKind;
      watchState.runningSignals = [];
      watchState.isTaskRunning = false;
      watchState.completedLatch = {
        statusLabel: finalStatus,
        terminalErrorKind: errKind,
        queryCount: snap.queryCount,
        responseCount: snap.responseCount,
        pureAnswerLength: snap.pureAnswerLength,
        contentHash: snap.contentHash,
        latchedAt: now,
      };
      idleSinceTs = 0;
      clearRefreshTimer();
      cancelPendingStepRecoveryTimers('terminal-' + finalStatus.toLowerCase());
      stopScrollLoop(true);
      if (prevStatus !== finalStatus && reason) {
        recordTraceEvent(
          finalStatus === 'ERROR' ? 'error-stop' : 'complete',
          finalStatus === 'ERROR' ? '⚠️ 检测到服务端异常/延迟中断' : '✅ 任务定稿完成',
          reason
        );
      }
      saveWatchSession(currentPath, watchState);
      updateGlobalTabRegistry(finalStatus, snap);
      if (didRun || finalStatus === 'ERROR') {
        emitLowNoiseNotification(finalStatus, snap, reason || snap.terminalErrorText || '');
      }
      renderBadgeText();
    };

    // ==================== v1.14/v1.17.2 终态错误 / 延迟中断优先识别（多 Agent Swarm 活跃确认或近期活跃 ProcessSession 仍在推送时不误锁 ERROR） ====================
    const swarmStillActiveForDelay =
      activeVerifyPolls.size > 0 ||
      confirmQueueDraining ||
      confirmClickQueue.length > 0 ||
      (now - lastClickTs < 15000) ||
      (snap.terminalErrorKind === 'DELAY' && hasLiveProcessSession(15000));
    if (snap.hasTerminalError && !hasHardActiveLocalSignal && !snap.thinkingIsActive && !swarmStillActiveForDelay) {
      commitTerminalLatch('ERROR', snap.terminalErrorText || snap.terminalErrorKind, snap.terminalErrorKind);
      return;
    }

    const explicitFinalizedDom = hasExplicitFinalizedDomMarkers(snap);
    if (!explicitFinalizedDom && (snap.sidebarBadgeState === 'IN_PROGRESS' || snap.sidebarBadgeState === 'NEEDS_INPUT')) {
      sawServerActiveForCurrentConv = true;
      remoteDoneConfirmStreak = 0;
    }

    const sidebarIndicatesUnreadDone =
      !hasHardActiveLocalSignal &&
      !snap.thinkingIsActive &&
      snap.sidebarBadgeState === 'UNREAD_DONE' &&
      (watchState.active || watchState.hadSubstantiveRun || sawServerActiveForCurrentConv || snap.pureAnswerLength >= 80);

    const sidebarTransitionedToDoneInBg =
      document.hidden &&
      !hasHardActiveLocalSignal &&
      !snap.thinkingIsActive &&
      snap.planPillState !== 'IN_PROGRESS' &&
      sawServerActiveForCurrentConv &&
      snap.sidebarBadgeState === 'TASK_ITEM';

    if (sidebarTransitionedToDoneInBg) {
      const snapVer = remoteSidebarState.ts || Date.now();
      if (snapVer !== (watchState.__lastDoneStreakTs || 0)) {
        watchState.__lastDoneStreakTs = snapVer;
        remoteDoneConfirmStreak += 1;
      }
    } else if (!sidebarIndicatesUnreadDone) {
      remoteDoneConfirmStreak = 0;
      watchState.__lastDoneStreakTs = 0;
    }

    // v1.14 前后台通用残留信号穿透：无硬活跃信号、正文与显式完成组件 (.response-footer.complete / FollowUp 按钮 / 完成底栏) 已就绪，
    // 即使残留 aria-busy / response-footer-animated / sidebar-in-progress 也直接定稿（消除前台/后台假运行与无限刷新）
    const onlyStaleSignalsRemain =
      !hasHardActiveLocalSignal &&
      !snap.thinkingIsActive &&
      !snap.hasPendingRequestNode &&
      !snap.hasUnhydratedConfirmCard &&
      !snap.hasActiveSubagents &&
      snap.planPillState !== 'IN_PROGRESS' &&
      signals.length > 0 &&
      signals.every((s) => s === 'aria-busy' || s === 'response-footer-animated' || s === 'sidebar-in-progress') &&
      explicitFinalizedDom &&
      snap.msSinceContentChange >= 8000 &&
      now - lastClickTs >= 12000;

    if (sidebarIndicatesUnreadDone || (sidebarTransitionedToDoneInBg && remoteDoneConfirmStreak >= 2) || onlyStaleSignalsRemain) {
      const reason = sidebarIndicatesUnreadDone
        ? '侧边栏未读完成信号 (UNREAD_DONE)'
        : onlyStaleSignalsRemain
          ? '正文已定稿且出现完成标记 (穿透陈旧动画/侧栏信号)'
          : '前台侧边栏同步完成 (TASK_ITEM)';
      commitTerminalLatch('COMPLETED', reason);
      return;
    }

    if (watchState.isTaskRunning) {
      const wasCompletedOrIdle = !watchState.active || watchState.statusLabel === 'COMPLETED' || watchState.statusLabel === 'ERROR' || watchState.statusLabel === 'IDLE';
      idleSinceTs = 0;
      watchState.statusLabel = 'RUNNING';
      if (!watchState.active) {
        watchState.active = true;
        watchState.hadSubstantiveRun = true;
        watchState.step = 0;
        watchState.unchangedRefreshStreak = 0;
        watchState.runStartedAt = wasCompletedOrIdle ? new Date().toISOString() : (watchState.runStartedAt || new Date().toISOString());
      } else {
        watchState.hadSubstantiveRun = true;
      }
      if (snap.msSinceContentChange < 4000) {
        maybeAutoFollowLatest('running-progress', false);
      }
      saveWatchSession(currentPath, watchState);
      updateGlobalTabRegistry(getEffectiveTabStatusKey(), snap);

      evaluateStepStallRecovery(snap, signals);
      if (state.autoRefresh && watchState.isLeaderTab && stepRecoveryState.phase === 'NONE') {
        if (nextRefreshTs > 0 && now >= nextRefreshTs - 500) {
          maybeTriggerRefresh();
        } else {
          scheduleExponentialRefresh();
        }
      }
      renderBadgeText();
      return;
    }

    if (stepRecoveryState.phase === 'POST_RELOAD_CHECK' || stepRecoveryState.phase === 'SEND_CONTINUE') {
      evaluateStepStallRecovery(snap, signals);
    }

    // 若页面刚打开即是已定稿历史完成页（即便 watchState.active 为 false），遇到显式定稿完成态也自动上锁防止后台残留信号唤醒假运行
    if (!watchState.active && explicitFinalizedDom && isTrulyCompletedResponse(snap, signals)) {
      watchState.completedLatch = {
        statusLabel: 'COMPLETED',
        terminalErrorKind: '',
        queryCount: snap.queryCount,
        responseCount: snap.responseCount,
        pureAnswerLength: snap.pureAnswerLength,
        contentHash: snap.contentHash,
        latchedAt: now,
      };
      watchState.statusLabel = 'COMPLETED';
      clearRefreshTimer();
      saveWatchSession(currentPath, watchState);
      renderBadgeText();
      return;
    }

    if (watchState.active) {
      const bootElapsed = now - pageBootAt;
      if (!explicitFinalizedDom && bootElapsed < LOAD_GRACE_MS) {
        if (state.autoRefresh && watchState.isLeaderTab) scheduleExponentialRefresh();
        renderBadgeText();
        return;
      }
      if (!watchState.isHydrated && bootElapsed < MAX_HYDRATION_WAIT_MS) {
        if (state.autoRefresh && watchState.isLeaderTab) scheduleExponentialRefresh();
        renderBadgeText();
        return;
      }

      const trulyCompleted = isTrulyCompletedResponse(snap, signals);

      // v1.14 快速定稿通道：若已有显式完成组件 (.response-footer.complete / FollowUp 按钮 / goal-footer) 且无任何活跃信号，
      // 仅需短护栏（点确认后 8s–18s + 稳定 3.5s）即切换 COMPLETED，不再白等 35s–75s
      const minPostClickGuard = explicitFinalizedDom ? ((snap.hasFollowUpWidget || snap.hasGoalFooter) ? 6000 : 15000) : POST_CLICK_DONE_GUARD_MS;
      const minQuietForDone = explicitFinalizedDom ? DONE_EXPLICIT_FAST_MS : CONTENT_QUIET_FOR_DONE_MS;

      if (
        now - lastClickTs < minPostClickGuard ||
        snap.msSinceContentChange < minQuietForDone ||
        snap.hasPendingWidgetInsideLast ||
        !trulyCompleted
      ) {
        idleSinceTs = 0;
        const stallLimitMs = Math.max(120, Number(state.stepRecoveryConfig?.timeoutSec) || DEFAULT_STEP_STALL_TIMEOUT_SEC) * 1000;
        if (!hasHardActiveLocalSignal && snap.msSinceContentChange >= stallLimitMs && stepRecoveryState.recoveryCount >= MAX_STEP_RECOVERIES_PER_RUN) {
          watchState.statusLabel = 'STALLED';
          watchState.active = false;
          clearRefreshTimer();
          saveWatchSession(currentPath, watchState);
          updateGlobalTabRegistry('STALLED', snap);
          renderBadgeText();
          return;
        }
        watchState.statusLabel = 'RUNNING';
        if (explicitFinalizedDom && trulyCompleted) {
          clearRefreshTimer();
          const waitLeft = Math.max(200, Math.max(minQuietForDone - snap.msSinceContentChange, minPostClickGuard - (now - lastClickTs)) + 120);
          setTimeout(() => { if (!instanceDisposed) evaluateWatchState(); }, Math.min(waitLeft, 16000));
        } else if (state.autoRefresh && watchState.isLeaderTab) {
          scheduleExponentialRefresh();
        }
        updateGlobalTabRegistry(getEffectiveTabStatusKey(), snap);
        renderBadgeText();
        return;
      }

      const requiredStableMs = explicitFinalizedDom
        ? DONE_EXPLICIT_FAST_MS
        : (defaultsState.currentConversationMode === 'TASK' && watchState.totalClickedInRun > 0 && !snap.hasGoalFooter
            ? DONE_STABLE_NO_GOAL_FOOTER_MS
            : DONE_STABLE_MS);

      if (explicitFinalizedDom) {
        clearRefreshTimer();
        if (snap.msSinceContentChange >= requiredStableMs) {
          commitTerminalLatch('COMPLETED', '显式定稿完成');
          return;
        }
      }
      if (idleSinceTs === 0) {
        idleSinceTs = now;
        if (!explicitFinalizedDom && state.autoRefresh && watchState.isLeaderTab) scheduleExponentialRefresh();
        setTimeout(() => { if (!instanceDisposed) evaluateWatchState(); }, requiredStableMs + 120);
      } else if (now - idleSinceTs >= requiredStableMs) {
        commitTerminalLatch('COMPLETED', explicitFinalizedDom ? '显式定稿完成' : '');
        return;
      }
    }

    renderBadgeText();
  }

  // ==================== 8. 对外控制面与跨 Tab 同步 ====================

  function broadcastConfigSync() {
    try {
      if (bc) {
        bc.postMessage({
          type: 'config-sync',
          tabId,
          enabled: state.enabled,
          blockDanger: state.blockDanger,
          autoRefresh: state.autoRefresh,
          defaultsConfig: { ...state.defaultsConfig },
          defaultHighEffort: state.defaultHighEffort,
          defaultTaskMode: state.defaultTaskMode,
          defaultNeonModel: state.defaultNeonModel,
          autoFollowBottom: state.autoFollowBottom,
          badgeVisible: state.badgeVisible,
          tabIndicator: state.tabIndicator,
          refreshConfig: state.refreshConfig,
          notifyConfig: state.notifyConfig,
        });
      }
    } catch {}
  }

  let heartbeatIntervalId = null;
  let confirmPollIntervalId = null;
  let bgPulseEmitIntervalId = null;
  let observer = null;

  // ==================== 8.1 后台 / 非聚焦免冻结与零节流执行引擎 (v1.15/v1.17) ====================
  const bgEngineStats = {
    keepAliveActive: false,
    keepAliveStarts: 0,
    keepAliveTicks: 0,
    bgPulseSentCount: 0,
    bgPulseReceivedCount: 0,
    lastBgPulseAt: 0,
    urgentDispatches: 0,
    hydrationNudges: 0,
    pendingHiddenClicks: 0,
  };
  let lastBgPulseSeenTs = 0;
  let lastHydrationNudgeTs = 0;
  let bgRtcPc1 = null;
  let bgRtcPc2 = null;
  let bgRtcDc1 = null;
  let bgRtcDc2 = null;
  let bgRtcPingTimer = null;
  let bgRtcStarting = false;
  const activeVerifyPolls = new Map(); // v1.17: fp -> { poll, card, btn, btnSig, startedAt }（并发多卡全部享有 0ms MutationObserver + bg-pulse 驱动）
  let activeAdvanceQueueFn = null;
  const confirmRetryDeadlines = new Map(); // fp -> { dueTs, fire }

  function runAllActiveVerifyPolls() {
    if (instanceDisposed || activeVerifyPolls.size === 0) return;
    for (const entry of Array.from(activeVerifyPolls.values())) {
      if (entry && typeof entry.poll === 'function') {
        try { entry.poll(); } catch {}
      }
    }
  }

  function nudgeUnhydratedConfirmCards() {
    const now = Date.now();
    if (now - lastHydrationNudgeTs < 2200) return false;
    if (isUserActivelyTypingOrInteracting(5000)) return false;
    const responses = document.querySelectorAll('model-response');
    const last = responses.length > 0 ? responses[responses.length - 1] : null;
    if (!last) return false;
    // v1.17.2: 仅当卡片内确实 0 个按钮（未水合）时才触发水合 nudge；已点击置灰的 .pending 确认卡不再误判为未水合
    const unhydratedCard = queryAllWithShallowShadow(
      last,
      '.attachment-container.action-card.pending, .attachment-container.action-card, action-card',
      4
    ).find((el) => queryAllWithShallowShadow(el, 'button, [role="button"]', 3).length === 0);
    const hasHydratedCardInLast = queryAllWithShallowShadow(last, CARD_ORDINAL_SELECTOR, 4).length > 0;
    const pendingPrompt = !unhydratedCard && !hasHydratedCardInLast
      ? Array.from(last.querySelectorAll('p.pending, span.pending')).find((p) => CONFIRM_PROMPT_TEXT_RE.test(p.textContent || p.innerText || ''))
      : null;
    const target = unhydratedCard || pendingPrompt;
    if (!target) return false;

    lastHydrationNudgeTs = now;
    bgEngineStats.hydrationNudges += 1;
    try {
      performScrollOnce();
      void target.offsetHeight;
      if (typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ block: 'center', behavior: 'instant' });
      }
      const sc = findChatScroller();
      if (sc) {
        void sc.scrollHeight;
        sc.dispatchEvent(new Event('scroll', { bubbles: false }));
      }
      window.dispatchEvent(new Event('resize'));
    } catch {}
    return true;
  }

  function stopBackgroundKeepAlive() {
    if (bgRtcPingTimer) {
      clearTimeout(bgRtcPingTimer);
      bgRtcPingTimer = null;
    }
    bgRtcStarting = false;
    bgEngineStats.keepAliveActive = false;
    try { if (bgRtcDc1) bgRtcDc1.close(); } catch {}
    try { if (bgRtcDc2) bgRtcDc2.close(); } catch {}
    try { if (bgRtcPc1) bgRtcPc1.close(); } catch {}
    try { if (bgRtcPc2) bgRtcPc2.close(); } catch {}
    bgRtcDc1 = null;
    bgRtcDc2 = null;
    bgRtcPc1 = null;
    bgRtcPc2 = null;
  }

  async function startBackgroundKeepAliveIfSupported() {
    if (instanceDisposed || bgEngineStats.keepAliveActive || bgRtcStarting) return;
    if (typeof RTCPeerConnection !== 'function') return;
    bgRtcStarting = true;
    try {
      const pc1 = new RTCPeerConnection({ iceServers: [] });
      const pc2 = new RTCPeerConnection({ iceServers: [] });
      bgRtcPc1 = pc1;
      bgRtcPc2 = pc2;
      pc1.onicecandidate = (e) => { if (e && e.candidate && bgRtcPc2 === pc2) pc2.addIceCandidate(e.candidate).catch(() => {}); };
      pc2.onicecandidate = (e) => { if (e && e.candidate && bgRtcPc1 === pc1) pc1.addIceCandidate(e.candidate).catch(() => {}); };
      const dc1 = pc1.createDataChannel('gac-bg-keepalive');
      bgRtcDc1 = dc1;
      pc2.ondatachannel = (ev) => {
        if (bgRtcPc2 !== pc2) return;
        bgRtcDc2 = ev.channel;
        bgRtcDc2.onmessage = () => {
          if (instanceDisposed || !bgEngineStats.keepAliveActive) return;
          bgEngineStats.keepAliveTicks += 1;
          if (document.hidden || !isTabActivelyFocused()) {
            emitBackgroundPulseIfDue('rtc-keepalive');
            onBackgroundWakeTick('rtc-keepalive');
          }
        };
      };
      const offer = await pc1.createOffer();
      await pc1.setLocalDescription(offer);
      await pc2.setRemoteDescription(offer);
      const answer = await pc2.createAnswer();
      await pc2.setLocalDescription(answer);
      await pc1.setRemoteDescription(answer);
      if (instanceDisposed || bgRtcPc1 !== pc1) {
        try { pc1.close(); pc2.close(); } catch {}
        return;
      }
      bgEngineStats.keepAliveActive = true;
      bgEngineStats.keepAliveStarts += 1;
      const scheduleRtcPing = () => {
        if (instanceDisposed || !bgEngineStats.keepAliveActive || bgRtcDc1 !== dc1) return;
        bgRtcPingTimer = setTimeout(() => {
          bgRtcPingTimer = null;
          if (instanceDisposed || !bgEngineStats.keepAliveActive || bgRtcDc1 !== dc1) return;
          try {
            if (dc1.readyState === 'open' && (document.hidden || !isTabActivelyFocused())) {
              dc1.send('1');
            }
          } catch {}
          scheduleRtcPing();
        }, 1600);
      };
      scheduleRtcPing();
    } catch {
      stopBackgroundKeepAlive();
    } finally {
      bgRtcStarting = false;
    }
  }

  function syncBackgroundKeepAlive() {
    const shouldKeepAlive =
      !instanceDisposed &&
      state &&
      state.enabled &&
      watchState.isConversationPage &&
      (document.hidden || !isTabActivelyFocused()) &&
      !watchState.completedLatch &&
      (watchState.active || watchState.isTaskRunning || confirmQueueDraining || confirmClickQueue.length > 0 || activeVerifyPolls.size > 0 || confirmRetryDeadlines.size > 0) &&
      watchState.statusLabel !== 'COMPLETED' &&
      watchState.statusLabel !== 'ERROR' &&
      watchState.statusLabel !== 'STALLED';
    if (shouldKeepAlive) {
      if (!bgEngineStats.keepAliveActive && !bgRtcStarting) {
        startBackgroundKeepAliveIfSupported();
      }
    } else if (bgEngineStats.keepAliveActive || bgRtcStarting || bgRtcPc1) {
      stopBackgroundKeepAlive();
    }
  }

  function emitBackgroundPulseIfDue(source = 'visible-timer') {
    if (instanceDisposed || !bc) return false;
    const now = Date.now();
    const minGap = source === 'visible-timer' ? (BG_PULSE_INTERVAL_MS - 320) : 1200;
    if (now - lastBgPulseSeenTs < minGap) return false;
    lastBgPulseSeenTs = now;
    bgEngineStats.bgPulseSentCount += 1;
    try {
      bc.postMessage({ type: 'bg-pulse', tabId, ts: now, source });
      return true;
    } catch {
      return false;
    }
  }

  let lastNetWakeScheduleTs = 0;
  netState.onSignal = (kind, phase, ts) => {
    if (instanceDisposed) return;
    if (kind === 'processSession' || kind === 'batchexecute-task' || kind === 'punctual') {
      if (document.hidden || !isTabActivelyFocused()) {
        if (ts - lastNetWakeScheduleTs >= 350) {
          lastNetWakeScheduleTs = ts;
          netState.networkWakeTriggers += 1;
          emitBackgroundPulseIfDue('net-signal');
          scheduleImmediateTask(() => onBackgroundWakeTick('net-signal'));
        }
      } else if (state && state.enabled && (confirmClickQueue.length > 0 || confirmQueueDraining || activeVerifyPolls.size > 0)) {
        scheduleImmediateTask(() => {
          runAllActiveVerifyPolls();
          runConfirmDispatchPass();
        });
      }
    }
  };

  let lastBgWakeEvalTs = 0;
  function onBackgroundWakeTick(_source = 'bg-pulse') {
    if (instanceDisposed) return;
    const now = Date.now();
    // 1. 优先推进受后台 setTimeout 节流卡住的全部并发确认校验、多卡节拍与重试定时器
    if (activeVerifyPolls.size > 0) {
      runAllActiveVerifyPolls();
    }
    if (confirmQueueDraining && typeof activeAdvanceQueueFn === 'function' && activeDrainStartedAt > 0 && now - activeDrainStartedAt >= SWARM_CLICK_PACE_MS) {
      try { activeAdvanceQueueFn(true); } catch {}
    }
    if (confirmRetryDeadlines.size > 0) {
      for (const [fpKey, entry] of Array.from(confirmRetryDeadlines.entries())) {
        if (entry && now >= entry.dueTs) {
          confirmRetryDeadlines.delete(fpKey);
          try { entry.fire(); } catch {}
        }
      }
    }
    // 2. 立即执行免节流确认扫描与点击派发
    if (state.enabled) {
      runConfirmDispatchPass();
    }
    // 3. 每 4s 驱动一次后台状态机巡检、主节点续租、未水合卡片唤醒与完成感知
    if (now - lastBgWakeEvalTs >= 4000) {
      lastBgWakeEvalTs = now;
      reconciler.lastEvalAt = now;
      ensureConversationDefaults();
      evaluateWatchState();
      syncBackgroundKeepAlive();
      if (document.hidden) {
        broadcastSidebarSnapshotIfFresh(false);
      }
    }
  }

  const initialDefaultsCfg = loadDefaultsCfg();

  const state = {
    version: '1.17.2',
    tabId,
    enabled: loadBool(STORAGE_KEY_ENABLED, DEFAULT_ENABLED),
    blockDanger: loadBool(STORAGE_KEY_BLOCK_DANGER, DEFAULT_BLOCK_DANGER),
    autoRefresh: loadBool(STORAGE_KEY_AUTO_REFRESH, DEFAULT_AUTO_REFRESH),
    defaultsConfig: initialDefaultsCfg,
    defaultMode: initialDefaultsCfg.mode,
    defaultModel: initialDefaultsCfg.model,
    defaultEffort: initialDefaultsCfg.effort,
    defaultHighEffort: initialDefaultsCfg.effort === 'high',
    defaultTaskMode: initialDefaultsCfg.mode === 'task',
    defaultNeonModel: initialDefaultsCfg.model === 'neon',
    autoFollowBottom: loadBool(STORAGE_KEY_AUTO_FOLLOW_BOTTOM, DEFAULT_AUTO_FOLLOW_BOTTOM),
    badgeVisible: loadBool(STORAGE_KEY_BADGE_VISIBLE, DEFAULT_BADGE_VISIBLE),
    tabIndicator: loadBool(STORAGE_KEY_TAB_INDICATOR, DEFAULT_TAB_INDICATOR),
    tracePanelOpen: loadBool(STORAGE_KEY_TRACE_PANEL_OPEN, DEFAULT_TRACE_PANEL_OPEN),
    stepRecoveryConfig: loadStepRecoveryCfg(),
    refreshConfig: loadRefreshCfg(),
    notifyConfig: loadNotifyCfg(),
    clickedCount: 0,
    lastClickedAt: null,
    lastClickedFingerprint: null,
    dismissedNudgeCount: 0,
    lastDismissedNudgeAt: null,
    dismissWellbeingNudgesNow() {
      return dismissWellbeingNudgesIfPresent();
    },
    defaults: defaultsState,
    watch: watchState,
    setTracePanelOpen(on) {
      state.tracePanelOpen = !!on;
      try {
        localStorage.setItem(STORAGE_KEY_TRACE_PANEL_OPEN, state.tracePanelOpen ? '1' : '0');
      } catch {}
      renderTracePanel();
      return state.tracePanelOpen;
    },
    setStepStallTimeoutSec(sec) {
      const clamped = Math.max(120, Math.min(3600, Math.round(Number(sec) || DEFAULT_STEP_STALL_TIMEOUT_SEC)));
      state.stepRecoveryConfig = { ...state.stepRecoveryConfig, timeoutSec: clamped };
      try { localStorage.setItem(STORAGE_KEY_STEP_RECOVERY_CFG, JSON.stringify(state.stepRecoveryConfig)); } catch {}
      renderTracePanel();
      return state.stepRecoveryConfig;
    },
    setStepRecoveryEnabled(on) {
      state.stepRecoveryConfig = { ...state.stepRecoveryConfig, enabled: !!on };
      try { localStorage.setItem(STORAGE_KEY_STEP_RECOVERY_CFG, JSON.stringify(state.stepRecoveryConfig)); } catch {}
      return state.stepRecoveryConfig;
    },
    getStepRecoveryState() {
      const now = Date.now();
      const elapsedSec = Math.max(0, Math.floor((now - (stepRecoveryState.lastProgressAt || now)) / 1000));
      return {
        config: { ...state.stepRecoveryConfig },
        ...stepRecoveryState,
        stepStalledSec: elapsedSec,
        maxRecoveriesPerRun: MAX_STEP_RECOVERIES_PER_RUN,
        hasActiveStopButton: !!findActiveStopButton(),
        hasEditor: !!findChatEditorAndSendButton().editor,
      };
    },
    getTraceStats() {
      return computeTraceStatsSnapshot();
    },
    broadcastSidebarNow() {
      broadcastSidebarSnapshotIfFresh(true);
      return true;
    },
    __simulateRemoteSidebarForTest(badgeState) {
      const cid = getCurrentConvId(currentPath);
      if (!cid) return null;
      remoteSidebarState.ts = Date.now();
      remoteSidebarState.fromVisible = true;
      remoteSidebarState.items = { [cid]: badgeState };
      evaluateWatchState();
      return state.getTabIndicatorState();
    },
    __simulateTickForTest(fakeDeltaMs) {
      traceState.lastTickAt = Date.now() - Math.max(0, Number(fakeDeltaMs) || 0);
      return computeTraceStatsSnapshot();
    },
    setTabIndicator(on) {
      state.tabIndicator = !!on;
      try {
        localStorage.setItem(STORAGE_KEY_TAB_INDICATOR, state.tabIndicator ? '1' : '0');
      } catch {}
      broadcastConfigSync();
      syncTabIndicator();
      return state.tabIndicator;
    },
    refreshIndicatorNow() {
      evaluateWatchState();
      return state.getTabIndicatorState();
    },
    getTabIndicatorState() {
      return {
        enabled: state.tabIndicator,
        statusKey: tabIndicatorRuntime.statusKey,
        titlePrefix: tabIndicatorRuntime.titlePrefix,
        title: document.title,
        cleanTitle: stripTabPrefix(document.title),
        faviconApplied: tabIndicatorRuntime.faviconApplied,
        faviconError: tabIndicatorRuntime.faviconError,
      };
    },
    setEnabled(on) {
      state.enabled = !!on;
      try {
        localStorage.setItem(STORAGE_KEY_ENABLED, state.enabled ? '1' : '0');
      } catch {}
      if (state.enabled) scheduleEnsureDefaults(100);
      broadcastConfigSync();
      renderBadgeText();
      return state.enabled;
    },
    setBlockDanger(on) {
      state.blockDanger = !!on;
      try {
        localStorage.setItem(STORAGE_KEY_BLOCK_DANGER, state.blockDanger ? '1' : '0');
      } catch {}
      broadcastConfigSync();
      return state.blockDanger;
    },
    setAutoRefresh(on) {
      state.autoRefresh = !!on;
      try {
        localStorage.setItem(STORAGE_KEY_AUTO_REFRESH, state.autoRefresh ? '1' : '0');
      } catch {}
      if (!state.autoRefresh) clearRefreshTimer();
      else evaluateWatchState();
      broadcastConfigSync();
      renderBadgeText();
      return state.autoRefresh;
    },
    setDefaultsConfig(partial, { applyNow = true } = {}) {
      const prev = state.defaultsConfig || loadDefaultsCfg();
      const next = persistDefaultsCfg({ ...prev, ...(partial || {}) });
      state.defaultsConfig = next;
      state.defaultMode = next.mode;
      state.defaultModel = next.model;
      state.defaultEffort = next.effort;
      state.defaultTaskMode = next.mode === 'task';
      state.defaultNeonModel = next.model === 'neon';
      state.defaultHighEffort = next.effort === 'high';

      if (partial && Object.prototype.hasOwnProperty.call(partial, 'mode') && next.mode !== 'keep') {
        userManuallyChoseMode = false;
        userManuallyChoseChatMode = false;
        autoModeAppliedForCurrentZeroState = false;
        autoTaskAppliedForCurrentZeroState = false;
      }
      if (partial && Object.prototype.hasOwnProperty.call(partial, 'model') && next.model !== 'keep') {
        userManuallyChoseModel = false;
        autoModelAppliedForCurrentZeroState = false;
        autoNeonAppliedForCurrentZeroState = false;
        if (applyNow) forceApplyDefaultsOnce = true;
      }
      if (partial && Object.prototype.hasOwnProperty.call(partial, 'effort') && next.effort !== 'keep') {
        userManuallyChoseEffort = false;
        effortCheckedPaths.clear();
      }
      if (applyNow && (next.mode !== 'keep' || next.model !== 'keep' || next.effort !== 'keep')) {
        forceApplyDefaultsOnce = true;
        scheduleEnsureDefaults(80);
      }
      broadcastConfigSync();
      renderBadgeText();
      return { ...state.defaultsConfig };
    },
    getDefaultsConfig() {
      return { ...state.defaultsConfig };
    },
    getDiscoveredModels() {
      return discoveredModels.map((m) => ({ ...m }));
    },
    setDefaultMode(modeChoice) {
      return state.setDefaultsConfig({ mode: modeChoice }).mode;
    },
    setDefaultModel(modelChoice) {
      return state.setDefaultsConfig({ model: modelChoice }).model;
    },
    setDefaultEffort(effortChoice) {
      return state.setDefaultsConfig({ effort: effortChoice }).effort;
    },
    setDefaultHighEffort(on) {
      state.setDefaultsConfig({ effort: on ? 'high' : 'keep' });
      return state.defaultHighEffort;
    },
    setDefaultTaskMode(on) {
      state.setDefaultsConfig({ mode: on ? 'task' : 'keep' });
      return state.defaultTaskMode;
    },
    setDefaultNeonModel(on) {
      state.setDefaultsConfig({ model: on ? 'neon' : 'keep' });
      return state.defaultNeonModel;
    },
    setAutoFollowBottom(on) {
      state.autoFollowBottom = !!on;
      try {
        localStorage.setItem(STORAGE_KEY_AUTO_FOLLOW_BOTTOM, state.autoFollowBottom ? '1' : '0');
      } catch {}
      if (state.autoFollowBottom) {
        userPausedAutoFollow = false;
        maybeAutoFollowLatest('toggle-on', true);
      }
      broadcastConfigSync();
      renderBadgeText();
      return state.autoFollowBottom;
    },
    scrollToLatestNow() {
      userPausedAutoFollow = false;
      const res = performScrollOnce();
      if (!res.atBottom && watchState.isConversationPage && watchState.active && watchState.statusLabel === 'RUNNING') {
        startPostRefreshScroll();
      }
      return res;
    },
    applyDefaultsNow() {
      userManuallyChoseChatMode = false;
      userManuallyChoseMode = false;
      userManuallyChoseEffort = false;
      userManuallyChoseModel = false;
      autoTaskAppliedForCurrentZeroState = false;
      autoModeAppliedForCurrentZeroState = false;
      autoNeonAppliedForCurrentZeroState = false;
      autoModelAppliedForCurrentZeroState = false;
      effortCheckedPaths.clear();
      forceApplyDefaultsOnce = true;
      ensureConversationDefaults();
      return defaultsState;
    },
    setBadgeVisible(on) {
      state.badgeVisible = !!on;
      try {
        localStorage.setItem(STORAGE_KEY_BADGE_VISIBLE, state.badgeVisible ? '1' : '0');
      } catch {}
      broadcastConfigSync();
      renderBadgeText();
      return state.badgeVisible;
    },
    setMinRefreshInterval(sec) {
      const minSec = Math.max(60, Number(sec) || 120);
      return state.setRefreshConfig({
        minIntervalSec: minSec,
        baseSec: Math.max(minSec, state.refreshConfig.baseSec || 180),
      });
    },
    setRefreshConfig(partial) {
      state.refreshConfig = sanitizeRefreshCfg({ ...state.refreshConfig, ...(partial || {}) });
      try {
        localStorage.setItem(STORAGE_KEY_REFRESH_CFG, JSON.stringify(state.refreshConfig));
      } catch {}
      if (watchState.active) {
        clearRefreshTimer();
        scheduleExponentialRefresh();
      }
      broadcastConfigSync();
      return state.refreshConfig;
    },
    setNotifyConfig(partial) {
      state.notifyConfig = sanitizeNotifyCfg({ ...state.notifyConfig, ...(partial || {}) });
      try {
        localStorage.setItem(STORAGE_KEY_NOTIFY_CFG, JSON.stringify(state.notifyConfig));
      } catch {}
      broadcastConfigSync();
      return state.notifyConfig;
    },
    getAllTabsRegistry() {
      try {
        return JSON.parse(localStorage.getItem(STORAGE_KEY_TAB_REGISTRY) || '{}');
      } catch {
        return {};
      }
    },
    getEventQueue() {
      try {
        return JSON.parse(localStorage.getItem(STORAGE_KEY_EVENT_QUEUE) || '[]');
      } catch {
        return [];
      }
    },
    getSidebarTasks() {
      return scanSidebarTaskList();
    },
    markEventReported(eventId) {
      try {
        const q = JSON.parse(localStorage.getItem(STORAGE_KEY_EVENT_QUEUE) || '[]');
        let changed = false;
        for (const ev of q) {
          if (ev && (ev.id === eventId || eventId === '*')) {
            ev.reportedExternal = true;
            changed = true;
          }
        }
        if (changed) localStorage.setItem(STORAGE_KEY_EVENT_QUEUE, JSON.stringify(q));
        return changed;
      } catch {
        return false;
      }
    },
    resetCircuitBreaker() {
      circuitBreakerTripped = false;
      circuitBreakerReason = '';
      recentClickTimestamps.length = 0;
      unverifiedClickedFingerprints.clear();
      resetConfirmQueueState('circuit-breaker-reset');
      evaluateWatchState();
      return { circuitBreakerTripped, circuitBreakerReason };
    },
    resetBackoff() {
      watchState.step = 0;
      watchState.refreshCount = 0;
      watchState.unchangedRefreshStreak = 0;
      clearRefreshTimer();
      saveWatchSession(currentPath, watchState);
      evaluateWatchState();
      return watchState;
    },
    scrollToLatest() {
      return performScrollOnce();
    },
    __teardown() {
      instanceDisposed = true;
      cancelPendingStepRecoveryTimers('teardown');
      releaseLeaderIfOwned(currentPath);
      clearRefreshTimer();
      stopScrollLoop(false);
      if (scanTimer) {
        clearTimeout(scanTimer);
        scanTimer = null;
      }
      if (animRescanTimer) {
        clearTimeout(animRescanTimer);
        animRescanTimer = null;
      }
      resetConfirmQueueState('teardown');
      if (trailingBgEvalTimer) {
        clearTimeout(trailingBgEvalTimer);
        trailingBgEvalTimer = null;
      }
      if (modeDefaultsTimer) clearTimeout(modeDefaultsTimer);
      if (heartbeatIntervalId) clearInterval(heartbeatIntervalId);
      if (confirmPollIntervalId) clearInterval(confirmPollIntervalId);
      if (bgPulseEmitIntervalId) clearInterval(bgPulseEmitIntervalId);
      if (traceTickIntervalId) clearInterval(traceTickIntervalId);
      if (netState && netState.onSignal) netState.onSignal = null;
      stopBackgroundKeepAlive();
      urgentTaskQueue.length = 0;
      if (urgentChannel) {
        try {
          urgentChannel.port1.onmessage = null;
          urgentChannel.port1.close();
          urgentChannel.port2.close();
        } catch {}
        urgentChannel = null;
      }
      if (observer) observer.disconnect();
      if (titleObserver) {
        titleObserver.disconnect();
        titleObserver = null;
      }
      restoreTabIndicator();
      document.removeEventListener('click', onDocumentUserClickCapture, true);
      window.removeEventListener('wheel', onGlobalWheelForAutoFollow, true);
      window.removeEventListener('storage', onWindowStorage);
      window.removeEventListener('gemini-auto-confirm:sync-config', onSyncConfigEvent);
      window.removeEventListener('beforeunload', onWindowBeforeUnload);
      window.removeEventListener('popstate', onWindowPopState);
      window.removeEventListener('online', onWindowOnline);
      window.removeEventListener('pageshow', onWindowPageShow);
      window.removeEventListener('offline', onWindowOffline);
      document.removeEventListener('visibilitychange', onDocVisibilityChange);
      document.removeEventListener('freeze', onDocFreeze);
      document.removeEventListener('resume', onDocResume);
      try {
        if (origHistoryPushState && history.pushState === wrappedPushState) history.pushState = origHistoryPushState;
        if (origHistoryReplaceState && history.replaceState === wrappedReplaceState) history.replaceState = origHistoryReplaceState;
      } catch {}
      if (badgeRoot && badgeRoot.isConnected) badgeRoot.remove();
      if (tracePanelRoot && tracePanelRoot.isConnected) tracePanelRoot.remove();
      if (bc) {
        try {
          bc.close();
        } catch {}
      }
    },
    getStatus() {
      inspectCurrentModeAndEffort();
      const snap = inspectConversationContent();
      return {
        version: state.version,
        tabId: state.tabId,
        enabled: state.enabled,
        blockDanger: state.blockDanger,
        autoRefresh: state.autoRefresh,
        defaultsConfig: { ...state.defaultsConfig },
        defaultMode: state.defaultMode,
        defaultModel: state.defaultModel,
        defaultEffort: state.defaultEffort,
        defaultHighEffort: state.defaultHighEffort,
        defaultTaskMode: state.defaultTaskMode,
        defaultNeonModel: state.defaultNeonModel,
        discoveredModels: state.getDiscoveredModels(),
        badgeVisible: state.badgeVisible,
        tabIndicator: state.tabIndicator,
        tabIndicatorState: state.getTabIndicatorState(),
        tracePanelOpen: state.tracePanelOpen,
        traceStats: state.getTraceStats(),
        stepRecovery: state.getStepRecoveryState(),
        refreshConfig: { ...state.refreshConfig },
        notifyConfig: { ...state.notifyConfig },
        clickedCount: state.clickedCount,
        dangerBlockedCount: lastDangerBlockedCount,
        lastClickedAt: state.lastClickedAt,
        dismissedNudgeCount: state.dismissedNudgeCount,
        lastDismissedNudgeAt: state.lastDismissedNudgeAt,
        defaults: { ...defaultsState },
        backgroundEngine: {
          ...bgEngineStats,
          hidden: !!document.hidden,
          tabHasFocus: isTabActivelyFocused(),
          queueLength: confirmClickQueue.length,
          queueDraining: confirmQueueDraining,
          activeVerifyCount: activeVerifyPolls.size,
        },
        networkEngine: (() => {
          pruneStaleProcessSessions();
          return {
            installed: !!netState.installed,
            lastServerActivityTs: netState.lastServerActivityTs,
            lastProcessSessionTs: netState.lastProcessSessionTs,
            lastBatchExecuteTs: netState.lastBatchExecuteTs,
            lastPunctualTs: netState.lastPunctualTs,
            processSessionEvents: netState.processSessionEvents,
            batchExecuteEvents: netState.batchExecuteEvents,
            punctualEvents: netState.punctualEvents,
            networkWakeTriggers: netState.networkWakeTriggers,
            activeProcessSessions: netState.activeProcessSessions,
          };
        })(),
        contentSnapshot: snap,
        watch: {
          ...watchState,
          runningSignals: [...watchState.runningSignals],
          humanBlockers: [...watchState.humanBlockers],
        },
      };
    },
  };

  let instanceDisposed = false;
  let origHistoryPushState = null;
  let origHistoryReplaceState = null;
  let wrappedPushState = null;
  let wrappedReplaceState = null;
  let trailingBgEvalTimer = null;

  window.__geminiAutoConfirm = state;
  syncDomTelemetryDataset();

  function onWindowStorage(e) {
    if (instanceDisposed || !e || !e.key) return;
    if (e.key === STORAGE_KEY_ENABLED) {
      let tabOv = null;
      try { tabOv = sessionStorage.getItem('gemini_auto_confirm_tab_enabled'); } catch {}
      state.enabled = tabOv === '1' ? true : (tabOv === '0' ? false : loadBool(STORAGE_KEY_ENABLED, DEFAULT_ENABLED));
    }
    else if (e.key === STORAGE_KEY_BLOCK_DANGER) state.blockDanger = loadBool(STORAGE_KEY_BLOCK_DANGER, DEFAULT_BLOCK_DANGER);
    else if (
      e.key === STORAGE_KEY_DEFAULTS_CFG ||
      e.key === STORAGE_KEY_DEFAULT_HIGH_EFFORT ||
      e.key === STORAGE_KEY_DEFAULT_TASK_MODE ||
      e.key === STORAGE_KEY_DEFAULT_NEON_MODEL
    ) {
      const next = loadDefaultsCfg();
      state.defaultsConfig = next;
      state.defaultMode = next.mode;
      state.defaultModel = next.model;
      state.defaultEffort = next.effort;
      state.defaultTaskMode = next.mode === 'task';
      state.defaultNeonModel = next.model === 'neon';
      state.defaultHighEffort = next.effort === 'high';
    } else if (e.key === STORAGE_KEY_DISCOVERED_MODELS) {
      discoveredModels = loadDiscoveredModels();
      if (tracePanelRoot && typeof tracePanelRoot.__refreshModelSelectOptions === 'function') {
        try { tracePanelRoot.__refreshModelSelectOptions(); } catch {}
      }
    }
    else if (e.key === STORAGE_KEY_AUTO_FOLLOW_BOTTOM) state.autoFollowBottom = loadBool(STORAGE_KEY_AUTO_FOLLOW_BOTTOM, DEFAULT_AUTO_FOLLOW_BOTTOM);
    else if (e.key === STORAGE_KEY_BADGE_VISIBLE) state.badgeVisible = loadBool(STORAGE_KEY_BADGE_VISIBLE, DEFAULT_BADGE_VISIBLE);
    else if (e.key === STORAGE_KEY_TAB_INDICATOR) state.tabIndicator = loadBool(STORAGE_KEY_TAB_INDICATOR, DEFAULT_TAB_INDICATOR);
    else if (e.key === STORAGE_KEY_STEP_RECOVERY_CFG) {
      state.stepRecoveryConfig = loadStepRecoveryCfg();
      if (!state.stepRecoveryConfig?.enabled) cancelPendingStepRecoveryTimers('disabled');
    }
    else if (e.key === STORAGE_KEY_AUTO_REFRESH) {
      state.autoRefresh = loadBool(STORAGE_KEY_AUTO_REFRESH, DEFAULT_AUTO_REFRESH);
      if (!state.autoRefresh) clearRefreshTimer();
      else evaluateWatchState();
    } else if (e.key === STORAGE_KEY_REFRESH_CFG) {
      state.refreshConfig = loadRefreshCfg();
    } else if (e.key === STORAGE_KEY_NOTIFY_CFG) {
      state.notifyConfig = loadNotifyCfg();
    }
    renderBadgeText();
  }
  window.addEventListener('storage', onWindowStorage);

  function onSyncConfigEvent() {
    if (instanceDisposed) return;
    let tabOv = null;
    try { tabOv = sessionStorage.getItem('gemini_auto_confirm_tab_enabled'); } catch {}
    state.enabled = tabOv === '1' ? true : (tabOv === '0' ? false : loadBool(STORAGE_KEY_ENABLED, DEFAULT_ENABLED));
    state.blockDanger = loadBool(STORAGE_KEY_BLOCK_DANGER, DEFAULT_BLOCK_DANGER);
    state.badgeVisible = loadBool(STORAGE_KEY_BADGE_VISIBLE, DEFAULT_BADGE_VISIBLE);
    state.autoRefresh = loadBool(STORAGE_KEY_AUTO_REFRESH, DEFAULT_AUTO_REFRESH);
    if (!state.autoRefresh) clearRefreshTimer();
    syncDomTelemetryDataset();
    renderBadgeText();
  }
  window.addEventListener('gemini-auto-confirm:sync-config', onSyncConfigEvent);

  if (bc) {
    bc.addEventListener('message', (ev) => {
      if (instanceDisposed) return;
      const msg = ev?.data;
      if (!msg || msg.tabId === tabId) return;
      if (msg.type === 'config-sync') {
        let tabOv = null;
        try { tabOv = sessionStorage.getItem('gemini_auto_confirm_tab_enabled'); } catch {}
        state.enabled = tabOv === '1' ? true : (tabOv === '0' ? false : !!msg.enabled);
        state.blockDanger = !!msg.blockDanger;
        state.autoRefresh = !!msg.autoRefresh;
        if (msg.defaultsConfig && typeof msg.defaultsConfig === 'object') {
          const next = sanitizeDefaultsCfg(msg.defaultsConfig);
          state.defaultsConfig = next;
          state.defaultMode = next.mode;
          state.defaultModel = next.model;
          state.defaultEffort = next.effort;
          state.defaultTaskMode = next.mode === 'task';
          state.defaultNeonModel = next.model === 'neon';
          state.defaultHighEffort = next.effort === 'high';
        } else {
          if (msg.defaultHighEffort !== undefined) state.defaultHighEffort = !!msg.defaultHighEffort;
          if (msg.defaultTaskMode !== undefined) state.defaultTaskMode = !!msg.defaultTaskMode;
          if (msg.defaultNeonModel !== undefined) state.defaultNeonModel = !!msg.defaultNeonModel;
        }
        if (msg.autoFollowBottom !== undefined) state.autoFollowBottom = !!msg.autoFollowBottom;
        state.badgeVisible = !!msg.badgeVisible;
        if (msg.tabIndicator !== undefined) state.tabIndicator = !!msg.tabIndicator;
        state.refreshConfig = sanitizeRefreshCfg(msg.refreshConfig);
        state.notifyConfig = sanitizeNotifyCfg(msg.notifyConfig);
        if (!state.autoRefresh) clearRefreshTimer();
        else evaluateWatchState();
        renderBadgeText();
      } else if (msg.type === 'bg-pulse') {
        const pulseTs = Number(msg.ts) || Date.now();
        lastBgPulseSeenTs = Math.max(lastBgPulseSeenTs, pulseTs);
        bgEngineStats.bgPulseReceivedCount += 1;
        bgEngineStats.lastBgPulseAt = pulseTs;
        if (document.hidden || !isTabActivelyFocused()) {
          scheduleImmediateTask(() => onBackgroundWakeTick('bc-pulse'));
        }
      } else if (msg.type === 'LEDGER_UPDATE' && msg.pathname === currentPath && msg.rec && typeof msg.rec === 'object') {
        const now = Date.now();
        if (Number(msg.rec.expiresAt) > now) {
          if (msg.fp) actionLedger.set(msg.fp, { ...msg.rec, fromTabId: msg.tabId });
          if (msg.crossKey) actionLedger.set(msg.crossKey, { ...msg.rec, fromTabId: msg.tabId });
        }
      } else if (msg.type === 'sidebar-snapshot' && msg.items && typeof msg.items === 'object') {
        const msgTs = Number(msg.ts) || 0;
        if (msgTs >= remoteSidebarState.ts && (msg.fromVisible || !remoteSidebarState.fromVisible || Date.now() - remoteSidebarState.ts > 20000)) {
          remoteSidebarState.ts = msgTs || Date.now();
          remoteSidebarState.fromVisible = !!msg.fromVisible;
          remoteSidebarState.items = msg.items;
          const myConvId = getCurrentConvId(currentPath);
          if (myConvId && Object.prototype.hasOwnProperty.call(msg.items, myConvId)) {
            const st = msg.items[myConvId];
            if (st === 'UNREAD_DONE' || st === 'NEEDS_INPUT' || st === 'TASK_ITEM' || st === 'IN_PROGRESS') {
              evaluateWatchState();
              if (st === 'NEEDS_INPUT') {
                scheduleImmediateTask(() => runConfirmDispatchPass());
                scheduleScan(3);
              }
            }
          }
        }
      }
    });
  }

  function onWindowBeforeUnload() {
    saveTraceSession();
    saveStepRecoverySession();
    releaseLeaderIfOwned(currentPath);
  }
  window.addEventListener('beforeunload', onWindowBeforeUnload);

  // v1.10: Action Ledger 多信号确认派发 + queued/running/dirty 分层防重入 Reconcile 调度器
  let scanTimer = null;
  let lastStreamMutationTs = 0;

  function resetConfirmQueueState(_reason = '') {
    routeGeneration += 1;
    drainSeq += 1;
    activeDrainSeq = 0;
    if (confirmQueuePaceTimer) {
      clearTimeout(confirmQueuePaceTimer);
      confirmQueuePaceTimer = null;
    }
    if (confirmQueueFollowupTimer) {
      clearTimeout(confirmQueueFollowupTimer);
      confirmQueueFollowupTimer = null;
    }
    for (const tid of confirmVerifyTimers) clearTimeout(tid);
    confirmVerifyTimers.clear();
    activeVerifyPolls.clear();
    for (const tid of confirmRetryTimers.values()) clearTimeout(tid);
    confirmRetryTimers.clear();
    confirmRetryDeadlines.clear();
    confirmRetryCounts.clear();
    inflightClickTimestamps.clear();
    while (confirmClickQueue.length > 0) {
      const item = confirmClickQueue.pop();
      if (item && item.btn) queuedConfirmButtons.delete(item.btn);
    }
    activeDrainItem = null;
    activeDrainStartedAt = 0;
    activeAdvanceQueueFn = null;
    confirmQueueDraining = false;
  }

  const POST_APPROVE_BTN_TEXT_RE = /^(?:已允许|已确认|已批准|已执行|正在运行|运行中|allowed|approved|confirmed|accepted|running|executing)$/i;

  function isConfirmButtonVerifiedDone(card, btn, btnSig = '') {
    if (!btn) return true;
    const btnConnected = !!btn.isConnected;
    if (btnConnected) {
      if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return true;
      const btnText = extractCleanButtonText(btn);
      if (btnText && POST_APPROVE_BTN_TEXT_RE.test(btnText)) return true;
      // v1.12/v1.17: 按钮自身/紧邻专用确认卡处于 busy 状态，或同卡片兄弟拒绝按钮已置灰（Gemini 审批后同步禁用 不允许+允许）
      const ownScope = findClosestAcrossShadow(btn, 'confirmation-split-button, .primary-button, remy-confirmation-card-v2, remy-confirmation-card') || btn;
      const ownBusy =
        btn.getAttribute('aria-busy') === 'true' ||
        (card && card.isConnected && card.getAttribute('aria-busy') === 'true') ||
        (ownScope !== card && queryAllWithShallowShadow(ownScope, 'mat-progress-spinner, .thinking-dots-animation', 2).length > 0);
      if (ownBusy) return true;
      const actionScope = findClosestAcrossShadow(btn, ACTION_GROUP_SCOPE_SELECTOR) || card;
      if (actionScope && actionScope.isConnected) {
        const siblingRejectBtns = queryAllWithShallowShadow(
          actionScope,
          'button[jslog^="329111;"], .secondary-button button, .confirmation-secondary-button button',
          3
        );
        if (
          siblingRejectBtns.length > 0 &&
          siblingRejectBtns.every((rb) => rb.disabled || rb.getAttribute('aria-disabled') === 'true')
        ) {
          return true;
        }
      }
      return false;
    }
    // 按钮已卸载：若卡片仍挂载且卡内已无同签名可点确认按钮，视为已确认
    if (card && card.isConnected) {
      const remaining = collectConfirmButtonsInCard(card, false).filter((b) => {
        if (!b || b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
        if (!btnSig) return true;
        const sig = b.getAttribute('data-test-id') || extractCleanButtonText(b) || b.getAttribute('aria-label') || 'btn';
        return sig === btnSig;
      });
      return remaining.length === 0;
    }
    // 卡片与按钮同时卸载：会话活跃、后台网络刚推送或存在近期活跃 ProcessSession 时确认（防旧计数泄漏误判）
    return !!(
      watchState.active ||
      hasLiveProcessSession(15000) ||
      (Date.now() - netState.lastServerActivityTs < 15000) ||
      findActiveStopButton() ||
      detectRunningSignals().length > 0
    );
  }

  function scheduleSwarmFollowupScan(delayMs = 600) {
    if (instanceDisposed) return;
    const gen = routeGeneration;
    if (confirmQueueFollowupTimer) clearTimeout(confirmQueueFollowupTimer);
    confirmQueueFollowupTimer = setTimeout(() => {
      confirmQueueFollowupTimer = null;
      if (!instanceDisposed && gen === routeGeneration && state.enabled) scheduleScan(3);
    }, delayMs);
  }

  function drainConfirmQueue() {
    if (instanceDisposed) return;
    // v1.12/v1.17: 后台 Tab setTimeout 节流逃逸——先驱动全部并发确认校验器；若当前活跃项已完成或超过节拍窗口，经由 activeAdvanceQueueFn(false) 原子退场，绝不留下 stale advanceQueue 误清后续项定时器
    if (activeVerifyPolls.size > 0) {
      runAllActiveVerifyPolls();
    }
    if (confirmQueueDraining) {
      const doneNow = !!(activeDrainItem && isConfirmButtonVerifiedDone(activeDrainItem.card, activeDrainItem.btn, activeDrainItem.btnSig));
      if (
        activeDrainItem &&
        (doneNow || Date.now() - activeDrainStartedAt >= SWARM_CLICK_PACE_MS)
      ) {
        if (typeof activeAdvanceQueueFn === 'function') {
          try { activeAdvanceQueueFn(false); } catch {}
        } else {
          if (confirmQueuePaceTimer) {
            clearTimeout(confirmQueuePaceTimer);
            confirmQueuePaceTimer = null;
          }
          confirmQueueDraining = false;
          activeDrainItem = null;
          activeDrainStartedAt = 0;
          activeDrainSeq = 0;
          activeAdvanceQueueFn = null;
        }
      } else {
        return;
      }
    }
    if (!state.enabled || circuitBreakerTripped) {
      while (confirmClickQueue.length > 0) {
        const it = confirmClickQueue.pop();
        if (it && it.btn) queuedConfirmButtons.delete(it.btn);
      }
      return;
    }

    // 跳过已失效/已确认/已锁定/校验中的条目，取下一张待点卡片
    let nextItem = null;
    while (confirmClickQueue.length > 0) {
      const candidate = confirmClickQueue.shift();
      if (!candidate || !candidate.btn) continue;
      queuedConfirmButtons.delete(candidate.btn);
      const { card, btn, fp } = candidate;
      if (!btn.isConnected || btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
      if (handledNodes.has(btn) || activeVerifyPolls.has(fp) || isFingerprintRecentlyClicked(fp) || isInflightClickCoolingDown(fp)) continue;
      if (isBlockedByDangerGuard(card)) continue;
      nextItem = candidate;
      break;
    }

    if (!nextItem) {
      // 队列清空后再补扫一次，捕获 Swarm 交错新挂载的确认卡
      scheduleSwarmFollowupScan(600);
      return;
    }

    const { card, btn, fp, btnSig, inPendingReveal } = nextItem;
    const nowTs = Date.now();
    while (recentClickTimestamps.length > 0 && nowTs - recentClickTimestamps[0] > CLICK_STORM_WINDOW_MS) {
      recentClickTimestamps.shift();
    }
    if (recentClickTimestamps.length >= CLICK_STORM_MAX_COUNT || watchState.totalClickedInRun >= MAX_CLICKS_PER_RUN) {
      circuitBreakerTripped = true;
      circuitBreakerReason = recentClickTimestamps.length >= CLICK_STORM_MAX_COUNT
        ? `30s内连续触发${recentClickTimestamps.length}次点击`
        : `单次任务累计点击达上限${MAX_CLICKS_PER_RUN}次`;
      console.warn('[Gemini Auto-Confirm v1.17] Circuit breaker tripped:', circuitBreakerReason);
      while (confirmClickQueue.length > 0) {
        const it = confirmClickQueue.pop();
        if (it && it.btn) queuedConfirmButtons.delete(it.btn);
      }
      return;
    }

    const gen = routeGeneration;
    const origPath = currentPath;
    const myDrainSeq = ++drainSeq;
    activeDrainSeq = myDrainSeq;
    confirmQueueDraining = true;
    activeDrainItem = nextItem;
    activeDrainStartedAt = nowTs;

    let advancedToNext = false;
    const advanceQueue = (scheduleNext = true) => {
      if (advancedToNext) return;
      advancedToNext = true;
      // v1.17: 严格校验 myDrainSeq === activeDrainSeq，彻底杜绝已退场旧卡误清下一张卡的 paceTimer 或抢跑 drainConfirmQueue
      if (activeDrainSeq === myDrainSeq) {
        if (confirmQueuePaceTimer) {
          clearTimeout(confirmQueuePaceTimer);
          confirmQueuePaceTimer = null;
        }
        activeDrainItem = null;
        activeDrainStartedAt = 0;
        activeDrainSeq = 0;
        activeAdvanceQueueFn = null;
        confirmQueueDraining = false;
      } else {
        return;
      }
      if (!scheduleNext || instanceDisposed || gen !== routeGeneration) return;
      if (confirmClickQueue.length > 0) {
        scheduleImmediateTask(() => drainConfirmQueue());
      } else {
        scheduleSwarmFollowupScan(500);
      }
    };
    activeAdvanceQueueFn = advanceQueue;

    const attempt = (confirmRetryCounts.get(fp) || 0) + 1;
    confirmRetryCounts.set(fp, attempt);

    const isConcurrentOrBg = !!document.hidden || !isTabActivelyFocused() || activeVerifyPolls.size > 0 || confirmClickQueue.length > 0;
    const verifyWindowMs = isConcurrentOrBg ? SWARM_VERIFY_BG_DEADLINE_MS : SWARM_VERIFY_DEADLINE_MS;

    // 仅写入短窗 pending 态；并立即解锁任何陈旧终态锁（如多 Agent 局部 DELAY 误锁 ERROR），恢复后台 WebRTC 保活
    clearTerminalCompletionLatch('confirm-click');
    setLedgerEntry(fp, 'pending', verifyWindowMs + 2500, 'confirm_card');
    inflightClickTimestamps.set(fp, nowTs);
    recentClickTimestamps.push(nowTs);
    lastClickTs = nowTs;
    watchState.hadSubstantiveRun = true;
    watchState.active = true;
    watchState.statusLabel = 'RUNNING';
    watchState.terminalErrorKind = '';
    idleSinceTs = 0;
    unhydratedConfirmSinceTs = 0;
    saveWatchSession(origPath, watchState);
    syncBackgroundKeepAlive();

    const useFallbackPointer = attempt >= 2;
    console.log(
      '[Gemini Auto-Confirm v1.17] dispatching paced click (attempt ' + attempt + '/' + MAX_CONFIRM_RETRIES + ', queueLeft=' + confirmClickQueue.length + ', pendingReveal=' + !!inPendingReveal + '):',
      (extractCleanButtonText(btn) || '').trim(),
      'fp=',
      fp
    );

    let dispatched = false;
    try {
      dispatched = dispatchRobustClick(btn, { fallbackPointer: useFallbackPointer, scroll: true });
    } catch (err) {
      console.warn('[Gemini Auto-Confirm v1.17] dispatchRobustClick threw:', err);
      dispatched = false;
    }
    if (!dispatched) {
      inflightClickTimestamps.delete(fp);
      actionLedger.delete(fp);
      persistLedgerToStorage(origPath);
      advanceQueue(true);
      return;
    }
    if (inPendingReveal) {
      bgEngineStats.pendingHiddenClicks += 1;
    }

    // 最多等待 SWARM_CLICK_PACE_MS 即推进下一张 Swarm 卡片（前一张提前置灰则更早推进）
    confirmQueuePaceTimer = setTimeout(() => advanceQueue(true), SWARM_CLICK_PACE_MS);

    const verifyDeadline = nowTs + verifyWindowMs;
    let pollCount = 0;
    let verifyTid = null;
    let settled = false;

    const cleanupVerify = () => {
      if (verifyTid) {
        clearTimeout(verifyTid);
        confirmVerifyTimers.delete(verifyTid);
        verifyTid = null;
      }
      const curEntry = activeVerifyPolls.get(fp);
      if (curEntry && curEntry.poll === pollConfirmVerify) {
        activeVerifyPolls.delete(fp);
      }
    };

    const finalizeConfirmed = () => {
      if (settled) return;
      settled = true;
      cleanupVerify();
      unverifiedClickedFingerprints.delete(fp);
      confirmRetryCounts.delete(fp);
      const prevRetryTimer = confirmRetryTimers.get(fp);
      if (prevRetryTimer) {
        clearTimeout(prevRetryTimer);
        confirmRetryTimers.delete(fp);
      }
      confirmRetryDeadlines.delete(fp);
      inflightClickTimestamps.delete(fp);
      handledNodes.add(btn);
      clearTerminalCompletionLatch('confirm-verified');
      setLedgerEntry(fp, 'confirmed', CLICK_LOCK_TTL_MS, 'confirm_card');
      recordTraceEvent('confirm-click', inPendingReveal ? '⚡ 后台自动确认成功(.pending)' : '⚡ 自动确认成功', (extractCleanButtonText(btn) || '确认').slice(0, 24));
      state.clickedCount += 1;
      state.lastClickedAt = new Date().toISOString();
      state.lastClickedFingerprint = fp;
      watchState.totalClickedInRun += 1;
      watchState.step = 0;
      watchState.unchangedRefreshStreak = 0;
      clearRefreshTimer();
      saveWatchSession(origPath, watchState);
      renderBadgeText();
      advanceQueue(true);
    };

    const pollConfirmVerify = () => {
      if (settled) {
        cleanupVerify();
        return;
      }
      if (verifyTid) {
        confirmVerifyTimers.delete(verifyTid);
        verifyTid = null;
      }
      if (instanceDisposed || gen !== routeGeneration || currentPath !== origPath) {
        settled = true;
        cleanupVerify();
        return;
      }
      pollCount += 1;
      try {
        const confirmed = isConfirmButtonVerifiedDone(card, btn, btnSig);
        if (confirmed) {
          finalizeConfirmed();
          return;
        }
        // 后台节流时至少执行 2 次有效轮询再超时降级，避免单次长节流直接误判失败
        if (Date.now() < verifyDeadline || pollCount < 2) {
          verifyTid = setTimeout(pollConfirmVerify, SWARM_VERIFY_POLL_MS);
          confirmVerifyTimers.add(verifyTid);
          return;
        }
        // 观测超时：先从活跃并发校验表移除
        settled = true;
        cleanupVerify();
        inflightClickTimestamps.delete(fp);
        const stillActionable = btn.isConnected && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true';
        if (stillActionable && attempt < MAX_CONFIRM_RETRIES) {
          const retryDelayMs = attempt === 1 ? 1000 : 2000;
          setLedgerEntry(fp, 'pending', retryDelayMs + 400, 'confirm_card');
          recordTraceEvent('confirm-click', '🔁 点击未生效，准备重试 (' + attempt + '/' + MAX_CONFIRM_RETRIES + ')', (extractCleanButtonText(btn) || '确认').slice(0, 24));
          renderBadgeText();
          let retryFired = false;
          const fireRetry = () => {
            if (retryFired) return;
            retryFired = true;
            const prevTid = confirmRetryTimers.get(fp);
            if (prevTid) clearTimeout(prevTid);
            confirmRetryTimers.delete(fp);
            confirmRetryDeadlines.delete(fp);
            if (!instanceDisposed && gen === routeGeneration && currentPath === origPath && state.enabled) {
              // v1.17: 重试退避期满前再次核验是否已在退避窗内完成确认，杜绝延迟生效后的重复点击与漏记账
              if (isConfirmButtonVerifiedDone(card, btn, btnSig)) {
                settled = false;
                finalizeConfirmed();
                return;
              }
              actionLedger.delete(fp);
              inflightClickTimestamps.delete(fp);
              persistLedgerToStorage(origPath);
              scheduleImmediateTask(() => runConfirmDispatchPass());
              scheduleScan(3);
            }
          };
          confirmRetryDeadlines.set(fp, { dueTs: Date.now() + retryDelayMs, fire: fireRetry });
          const rt = setTimeout(fireRetry, retryDelayMs);
          confirmRetryTimers.set(fp, rt);
          advanceQueue(true);
          return;
        }
        // 若超时瞬间按钮已不可点/已卸载，仍按确认成功收口
        if (!stillActionable && isConfirmButtonVerifiedDone(card, btn, btnSig)) {
          settled = false;
          finalizeConfirmed();
          return;
        }
        // 重试耗尽后写入短窗 unknown 锁（45s 可自愈），并清空重试计数以便后续恢复
        confirmRetryCounts.delete(fp);
        setLedgerEntry(fp, 'unknown', UNKNOWN_LOCK_TTL_MS, 'confirm_card');
        recordTraceEvent('confirm-click', '⚠️ 确认结果未知（45s后可复检）', (extractCleanButtonText(btn) || '确认').slice(0, 24));
        renderBadgeText();
        advanceQueue(true);
      } catch {
        settled = true;
        cleanupVerify();
        advanceQueue(true);
      }
    };

    activeVerifyPolls.set(fp, { poll: pollConfirmVerify, card, btn, btnSig, startedAt: nowTs });
    if (isConfirmButtonVerifiedDone(card, btn, btnSig)) {
      scheduleImmediateTask(() => {
        if (!instanceDisposed && !settled) {
          pollConfirmVerify();
        }
      });
    } else {
      verifyTid = setTimeout(pollConfirmVerify, SWARM_VERIFY_POLL_MS);
      confirmVerifyTimers.add(verifyTid);
    }
  }

  function runConfirmDispatchPass() {
    dismissWellbeingNudgesIfPresent();
    watchState.isLeaderTab = acquireOrCheckLeader(currentPath);
    if (!state.enabled || !watchState.isLeaderTab || circuitBreakerTripped) return;

    if (activeVerifyPolls.size > 0) {
      runAllActiveVerifyPolls();
    }

    let candidates = findConfirmButtons();
    if (candidates.length === 0) {
      // v1.12/v1.15/v1.17: 若当前无可见确认卡但存在阻塞态 Swarm 子智能体行，自动展开以露出确认卡（后台同时走 MessageChannel 快速复扫）
      if (tryExpandBlockedSubagentRows() > 0) {
        scheduleImmediateTask(() => { if (!instanceDisposed && state.enabled) runConfirmDispatchPass(); });
        scheduleSwarmFollowupScan(300);
      } else if (!isTabActivelyFocused()) {
        nudgeUnhydratedConfirmCards();
      }
      if (confirmClickQueue.length > 0) {
        drainConfirmQueue();
      }
      return;
    }

    let enqueued = 0;
    for (const item of candidates) {
      if (!item || !item.btn || queuedConfirmButtons.has(item.btn)) continue;
      if (handledNodes.has(item.btn) || activeVerifyPolls.has(item.fp) || isFingerprintRecentlyClicked(item.fp) || isInflightClickCoolingDown(item.fp)) continue;
      queuedConfirmButtons.add(item.btn);
      confirmClickQueue.push(item);
      enqueued += 1;
    }
    if (enqueued > 0 || confirmClickQueue.length > 0) {
      drainConfirmQueue();
    }
  }

  let urgentBypassScheduled = false;
  let lastUrgentBypassAt = 0;

  const reconciler = {
    queued: false,
    running: false,
    dirtyLevel: 0,
    lastRunAt: 0,
    lastEvalAt: 0,

    request(level = 2) {
      if (instanceDisposed || level <= 0) return;
      this.dirtyLevel = Math.max(this.dirtyLevel, level);
      const now = Date.now();
      const unfocusedOrHidden = document.hidden || !isTabActivelyFocused();

      // v1.15: 后台/非聚焦标签页遇到 level===3 紧急确认卡变更时，绝不落入被 Chrome 节流 1s~60s 的 setTimeout！
      // 即使上一次流式 flush 刚在几十毫秒前跑过，也直接走 MessageChannel 零延迟通道立刻派发确认点击
      if (level >= 3 && unfocusedOrHidden && !urgentBypassScheduled && now - lastUrgentBypassAt >= 35) {
        urgentBypassScheduled = true;
        scheduleImmediateTask(() => {
          urgentBypassScheduled = false;
          lastUrgentBypassAt = Date.now();
          bgEngineStats.urgentDispatches += 1;
          if (!instanceDisposed && state.enabled) {
            runConfirmDispatchPass();
          }
        });
      }

      if (this.running) return;
      const minGap = unfocusedOrHidden
        ? (this.dirtyLevel >= 3 ? 60 : 1200)
        : (this.dirtyLevel >= 3 ? 100 : this.dirtyLevel === 2 ? 450 : 1800);
      const remaining = Math.max(0, minGap - (now - this.lastRunAt));

      if (this.queued) {
        if (this.dirtyLevel >= 3 && (unfocusedOrHidden || remaining < 200) && scanTimer) {
          clearTimeout(scanTimer);
          scanTimer = null;
          this.queued = false;
        } else {
          return;
        }
      }
      this.queued = true;
      // v1.15: 后台或高优确认任务优先走 MessageChannel (scheduleImmediateTask)，彻底免疫后台 setTimeout 60s 冻结
      if (remaining === 0 || (this.dirtyLevel >= 3 && unfocusedOrHidden)) {
        scheduleImmediateTask(() => {
          if (instanceDisposed || !this.queued) return;
          this.queued = false;
          this.flush();
        });
      } else {
        scanTimer = setTimeout(() => {
          scanTimer = null;
          this.queued = false;
          this.flush();
        }, remaining);
      }
    },

    flush() {
      if (instanceDisposed || this.running) return;
      const level = this.dirtyLevel;
      this.dirtyLevel = 0;
      this.running = true;
      const now = Date.now();
      this.lastRunAt = now;
      try {
        runConfirmDispatchPass();
        if (level >= 2 || now - this.lastEvalAt >= 1500) {
          this.lastEvalAt = now;
          ensureConversationDefaults();
          evaluateWatchState();
          syncBackgroundKeepAlive();
        }
        if (document.hidden) {
          broadcastSidebarSnapshotIfFresh(false);
        }
      } finally {
        this.running = false;
        if (this.dirtyLevel > 0 && !instanceDisposed) {
          scheduleImmediateTask(() => this.request(this.dirtyLevel));
        }
      }
    },
  };

  function scheduleScan(level = 3) {
    reconciler.request(level);
  }

  function onWindowPopState() {
    if (!instanceDisposed) handleRouteChange(location.pathname);
  }
  try {
    origHistoryPushState = history.pushState;
    origHistoryReplaceState = history.replaceState;
    wrappedPushState = function (...args) {
      const r = origHistoryPushState.apply(this, args);
      setTimeout(() => { if (!instanceDisposed) handleRouteChange(location.pathname); }, 50);
      return r;
    };
    wrappedReplaceState = function (...args) {
      const r = origHistoryReplaceState.apply(this, args);
      setTimeout(() => { if (!instanceDisposed) handleRouteChange(location.pathname); }, 50);
      return r;
    };
    history.pushState = wrappedPushState;
    history.replaceState = wrappedReplaceState;
    window.addEventListener('popstate', onWindowPopState);
  } catch {}

  function onPageLifecycleWake(source) {
    if (instanceDisposed) return;
    accumulateTraceDurations(getEffectiveTabStatusKey());
    if (source === 'resume' || source === 'online' || source === 'bfcache' || source === 'visible') {
      wakeReloadGraceUntilTs = Math.max(wakeReloadGraceUntilTs, Date.now() + WAKE_RELOAD_GRACE_MS);
      if (source !== 'visible') {
        recordTraceEvent('lifecycle', source === 'resume' ? '🌅 标签页从冻结恢复' : source === 'bfcache' ? '🔄 页面从缓存恢复' : '🌐 网络恢复在线', '缓冲 8s 巡检');
      }
    }
    scheduleScan(3);
  }

  function onDocVisibilityChange() {
    if (instanceDisposed) return;
    accumulateTraceDurations(getEffectiveTabStatusKey());
    if (!document.hidden) {
      const isActivelyRunning = watchState.active && watchState.statusLabel === 'RUNNING';
      if (
        watchState.isConversationPage &&
        isActivelyRunning &&
        (watchState.scrollPending || watchState.deferredScrollUntilVisible || (state.autoFollowBottom && !userPausedAutoFollow && getScrollerDistanceFromBottom() > 160))
      ) {
        startPostRefreshScroll();
      } else if (!isActivelyRunning && (watchState.scrollPending || watchState.deferredScrollUntilVisible)) {
        stopScrollLoop(true);
      }
      ensureConversationDefaults();
      onPageLifecycleWake('visible');
      syncBackgroundKeepAlive();
    } else {
      saveTraceSession();
      syncBackgroundKeepAlive();
      if (state.enabled) {
        scheduleImmediateTask(() => runConfirmDispatchPass());
      }
    }
  }
  function onDocFreeze() {
    if (instanceDisposed) return;
    recordTraceEvent('lifecycle', '❄️ 标签页进入冻结', '');
    saveTraceSession();
  }
  function onDocResume() { onPageLifecycleWake('resume'); }
  function onWindowOnline() { onPageLifecycleWake('online'); }

  function onWindowPageShow(e) { if (e && e.persisted) onPageLifecycleWake('bfcache'); }
  function onWindowOffline() {
    clearRefreshTimer();
    cancelPendingStepRecoveryTimers('offline');
  }
  document.addEventListener('visibilitychange', onDocVisibilityChange);
  document.addEventListener('freeze', onDocFreeze);
  document.addEventListener('resume', onDocResume);
  window.addEventListener('online', onWindowOnline);
  window.addEventListener('pageshow', onWindowPageShow);
  window.addEventListener('offline', onWindowOffline);

  function toElementNode(node) {
    if (!node) return null;
    return node.nodeType === 1 ? node : node.parentElement;
  }

  function isOwnUiNode(node) {
    const el = toElementNode(node);
    if (!el) return false;
    if (badgeRoot && badgeRoot.contains(el)) return true;
    if (tracePanelRoot && tracePanelRoot.contains(el)) return true;
    if (document.head && document.head.contains(el)) return true;
    return false;
  }

  const URGENT_NODE_SELECTOR = [
    'remy-confirmation-card-v2', 'remy-confirmation-card', 'tool-confirmation-card', 'gem-banner[data-test-id="consent-card-banner"]',
    'confirmation-card', 'mcp-consent-card', 'actuation-consent-card',
    'agentic-confirmation-widget', '.attachment-container.action-card', 'action-card',
    'remy-subagents-status-row', '.subagent-content', '.cdk-overlay-pane',
    'digital-wellbeing-nudge', 'mat-dialog-container',
    'button.stop', 'button[aria-label*="停止"]', 'button[aria-label*="Stop"]'
  ].join(',');

  const STATE_NODE_SELECTOR = [
    'model-response', 'user-query', 'pending-request', 'pending-response',
    'remy-goal-status-badge', 'remy-goal-status-footer', '.response-footer',
    'spark-thinking-steps', '.thinking-header', 'model-thoughts',
    '.thinking-dots-animation', 'message-actions', 'input-area-v2',
    'gem-segmented-button-row', 'bard-mode-switcher'
  ].join(',');

  const CONFIRM_PROMPT_TEXT_RE = /您确定要继续执行此操作吗|Are you sure you want to continue/i;

  // v1.10: 分层变更过滤（0=忽略, 1=流式慢通道, 2=状态变更, 3=紧急确认卡/弹窗/Stop）
  function classifyMutation(record) {
    if (!record || isOwnUiNode(record.target)) return 0;
    const el = toElementNode(record.target);
    if (!el) return 0;

    if (record.type === 'childList') {
      const scanList = (list) => {
        let lvl = 0;
        for (let i = 0; i < list.length; i++) {
          const n = list[i];
          if (isOwnUiNode(n)) continue;
          if (n.nodeType === 1) {
            if ((n.matches && n.matches(URGENT_NODE_SELECTOR)) || (n.querySelector && n.querySelector(URGENT_NODE_SELECTOR))) return 3;
            if ((n.matches && n.matches(STATE_NODE_SELECTOR)) || (n.querySelector && n.querySelector(STATE_NODE_SELECTOR))) lvl = Math.max(lvl, 2);
          } else if (n.nodeType === 3 && CONFIRM_PROMPT_TEXT_RE.test(n.nodeValue || '')) {
            return 3;
          }
        }
        return lvl;
      };
      const addedLvl = scanList(record.addedNodes);
      if (addedLvl === 3) return 3;
      const removedLvl = scanList(record.removedNodes);
      const maxChildLvl = Math.max(addedLvl, removedLvl);
      if (maxChildLvl > 0) return maxChildLvl;
      if (el.closest && el.closest(URGENT_NODE_SELECTOR)) return 3;
      if (el.closest && el.closest(STATE_NODE_SELECTOR)) return 1;
      return 0;
    }

    if (record.type === 'attributes') {
      if (el.closest && el.closest(URGENT_NODE_SELECTOR)) return 3;
      if (record.attributeName === 'class' || record.attributeName === 'inert') {
        if (el.matches && (el.matches('response-element') || (el.classList && el.classList.contains('attachment-container')))) return 3;
        return (el.matches && el.matches(STATE_NODE_SELECTOR)) || (el.closest && el.closest('remy-goal-status-badge, .response-footer, .thinking-header, model-thoughts')) ? 2 : 0;
      }
      return (el.matches && el.matches('button, [role="button"], [aria-busy]')) || (el.closest && el.closest(STATE_NODE_SELECTOR)) ? 2 : 0;
    }

    if (record.type === 'characterData') {
      const txt = record.target.nodeValue || '';
      if ((el.closest && el.closest(URGENT_NODE_SELECTOR)) || CONFIRM_PROMPT_TEXT_RE.test(txt)) return 3;
      if (el.closest && el.closest('.thinking-header, model-thoughts, remy-goal-status-badge, remy-goal-status-footer, p.pending, span.pending')) return 2;
      if (el.closest && el.closest('model-response, .markdown-main-panel')) {
        lastStreamMutationTs = Date.now();
        return 1;
      }
      return 0;
    }
    return 0;
  }

  let mutationVerifyScheduled = false;
  observer = new MutationObserver((mutations) => {
    if (instanceDisposed) return;
    // v1.15/v1.17: 若当前存在任意并发待校验确认卡，DOM 变更直接通过 MessageChannel 0ms 驱动全部 activeVerifyPolls，
    // 让后台 Swarm 多卡批确认无需等待被节流的 setTimeout 即可毫秒级级联验证并推进所有卡片
    if (activeVerifyPolls.size > 0 && !mutationVerifyScheduled) {
      mutationVerifyScheduled = true;
      scheduleImmediateTask(() => {
        mutationVerifyScheduled = false;
        if (!instanceDisposed && activeVerifyPolls.size > 0) {
          runAllActiveVerifyPolls();
        }
      });
    }
    let maxLevel = 0;
    for (let i = 0; i < mutations.length; i++) {
      const lvl = classifyMutation(mutations[i]);
      if (lvl > maxLevel) maxLevel = lvl;
      if (maxLevel === 3) break;
    }
    if (maxLevel > 0) {
      reconciler.request(maxLevel);
    }
  });
  observer.observe(document.body || document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['disabled', 'aria-disabled', 'aria-busy', 'aria-pressed', 'aria-checked', 'aria-selected', 'class', 'hidden', 'inert'],
  });

  confirmPollIntervalId = setInterval(() => {
    if (!instanceDisposed && state.enabled) {
      if (confirmClickQueue.length > 0 || confirmQueueDraining || activeVerifyPolls.size > 0 || findConfirmButtons().length > 0 || parseSubagentsStatusRows(document).blocked > 0) {
        scheduleScan(3);
      }
    }
  }, FAST_CONFIRM_POLL_MS);

  // v1.15: 任意可见 Gemini 标签页每 1.5s 向同 Profile 后台标签页广播一次免节流 I/O 脉冲（单脉冲自动去重，多开窗口不放大流量）
  if (bc) {
    bgPulseEmitIntervalId = setInterval(() => {
      if (instanceDisposed) return;
      if (!document.hidden) {
        emitBackgroundPulseIfDue('visible-timer');
      } else if (bgEngineStats.keepAliveActive || (Date.now() - netState.lastServerActivityTs < 10000)) {
        emitBackgroundPulseIfDue('hidden-active-timer');
      }
    }, BG_PULSE_INTERVAL_MS);
  }

  heartbeatIntervalId = setInterval(() => {
    if (instanceDisposed) return;
    dismissWellbeingNudgesIfPresent();
    ensureConversationDefaults();
    evaluateWatchState();
    syncBackgroundKeepAlive();
    broadcastSidebarSnapshotIfFresh(false);
  }, HEARTBEAT_MS);

  traceTickIntervalId = setInterval(() => {
    if (instanceDisposed || document.hidden) return;
    if (watchState.active || watchState.statusLabel === 'RUNNING' || watchState.statusLabel === 'NEEDS_HUMAN' || state.tracePanelOpen) {
      renderBadgeText();
    }
  }, 1000);

  if (watchState.scrollPending && watchState.isConversationPage && watchState.active && watchState.statusLabel === 'RUNNING') {
    startPostRefreshScroll();
  } else if (watchState.scrollPending && (!watchState.active || watchState.statusLabel !== 'RUNNING')) {
    stopScrollLoop(true);
  }

  ensureTitleObserver();
  evaluateWatchState();
  scheduleScan();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startGeminiAutoConfirmMain, { once: true });
  } else {
    startGeminiAutoConfirmMain();
  }
})();