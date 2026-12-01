/**
 * dsh-session-notifier — Client half.
 *
 * 目标：任何一个会话（Session）把一轮任务跑完、从 running 变回 idle 时，
 *   1) 在页面右下角弹出一条可点击的提示卡（点击直达该会话）；
 *   2) 播两声柔和的提示音（页面在前台且用户正看着时不响，避免打扰）；
 *   3) 页面在后台时，额外发一条系统通知（已授权的前提下）。
 *
 * 数据来源：宿主对每个 Agent 的 running 状态变化都会 `ctx.emit('api-session/status', agent.id, running)`，
 * 这条事件在转发白名单里，客户端用 `ctx.remote.$on('api-session/status', ...)` 订阅即可，
 * 不需要轮询、不需要宿主半代码。
 *
 * 注意：宿主对**所有** Agent（含子代理）都发这条事件，所以这里会按会话列表的
 * `origin === 'subagent'` / `parentId` 过滤掉子代理，只为用户手上的会话提示；
 * 用户正盯着那个会话时（主视区持有 + 页面有焦点）则完全不出提示。
 */
window.__ModuleLoader__.load({
  id: 'dsh-session-notifier',
  factory(require) {
    'use strict';

    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    const React = require('react');
    const h = React.createElement;

    // ── 可调参数 ───────────────────────────────────────────────────────────────
    const NAMESPACE = 'session.notifier';
    const MUTE_STORAGE_KEY = 'dsh-session-notifier:muted';
    /** 桌面通知开关：写 '0' 表示用户关掉，缺省即开启。 */
    const SYSTEM_STORAGE_KEY = 'dsh-session-notifier:system';
    /** 同时最多堆叠几条提示卡。 */
    const MAX_TOASTS = 3;
    /** 页面在前台时，提示卡停留时长。 */
    const TOAST_LIFETIME_MS = 120000;
    /** lifetime <= 0 表示常驻：不自动消失，直到用户点开、关掉或被更新的卡片挤掉。 */
      /** 提示音音量（0~1，实际峰值取一半左右，避免刺耳）。 */
    const CHIME_GAIN = 0.09;

    // ── 内置文案（locale 服务缺位时的兜底；正常走 locale 服务） ──────────────
    const STRINGS = {
      en: {
        title: 'Session finished',
        body: 'A session finished — open it to read the result.',
        open: 'Open',
        mute: 'Mute',
        unmute: 'Unmute',
        dismiss: 'Dismiss',
        enableSystem: 'Desktop alerts',
        settingsTitle: 'Completion alerts',
        settingsDesc: 'Show a card and play a chime when a session finishes. With desktop notifications on, the alert also appears outside the browser tab — even while you work in another app — as long as this page stays open.',
        soundLabel: 'Chime',
        systemLabel: 'Desktop notification',
        systemBlocked: 'Blocked in the browser settings',
        systemUnsupported: 'Not supported by this browser',
      },
      zh: {
        title: '会话任务已完成',
        body: '有一个会话已完成，点击查看结果。',
        open: '打开会话',
        mute: '静音',
        unmute: '取消静音',
        dismiss: '关闭',
        enableSystem: '开启系统通知',
        testTitle: '这是一条测试提醒',
        settingsTitle: '完成提醒',
        settingsDesc: '会话跑完时弹卡片并响铃。开启桌面通知后，即使页面在后台、你正在别的应用里，也会收到系统弹窗（本页面需保持打开）。',
        soundLabel: '提示音',
        systemLabel: '桌面通知',
        systemBlocked: '已被浏览器设置拦截',
        systemUnsupported: '当前浏览器不支持',
      },
    };

    /**
     * 界面语言：`<html lang>` 由 locale 服务投影，最贴近肉眼所见，优先用它；
     * 再退回 locale 服务快照与浏览器语言。
     */
    function uiLocaleId() {
      if (typeof document !== 'undefined' && document.documentElement !== null) {
        const lang = document.documentElement.lang;
        if (typeof lang === 'string' && lang !== '') return lang;
      }
      const locale = service('locale');
      if (locale !== undefined && typeof locale.getSnapshot === 'function') {
        try {
          const snapshot = locale.getSnapshot();
          if (snapshot !== undefined && typeof snapshot.active === 'string' && snapshot.active !== '') {
            return snapshot.active;
          }
        } catch (error) {
          /* 回退到浏览器语言 */
        }
      }
      return typeof navigator !== 'undefined' && typeof navigator.language === 'string' ? navigator.language : 'en';
    }

    function translate(key) {
      const primary = uiLocaleId().toLowerCase().split('-')[0];
      const dict = primary === 'zh' ? STRINGS.zh : STRINGS.en;
      if (dict[key] !== undefined) return dict[key];
      return STRINGS.en[key] !== undefined ? STRINGS.en[key] : key;
    }

    // ── 样式：由模块加载器 claim 到本插件名下，卸载时自动移除 ────────────────
    const CSS = `
.dsn-stack{position:fixed;right:20px;bottom:var(--dsn-bottom,136px);z-index:99999;display:flex;flex-direction:column;align-items:flex-end;gap:12px;max-width:min(460px,calc(100vw - 40px));pointer-events:none}
.dsn-toast{position:relative;pointer-events:auto;box-sizing:border-box;display:flex;align-items:flex-start;gap:14px;width:100%;min-width:min(360px,calc(100vw - 40px));padding:16px 44px 16px 16px;border-radius:14px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.14));background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#16181d);box-shadow:0 18px 44px rgba(15,23,42,.22),0 3px 8px rgba(15,23,42,.1);font-size:14px;line-height:1.55;cursor:pointer;animation:dsn-in .22s ease-out}
.dsn-toast:hover{border-color:var(--dsw-alias-brand-primary,#3b82f6)}
.dsn-toast:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:2px}
@keyframes dsn-in{from{opacity:0;transform:translateY(12px) scale(.98)}to{opacity:1;transform:translateY(0) scale(1)}}
.dsn-icon{position:relative;flex:0 0 auto;width:24px;height:24px;margin-top:1px;border-radius:50%;background:rgba(31,157,99,.14);border:1px solid rgba(31,157,99,.5)}
.dsn-icon::after{content:'';position:absolute;left:7px;top:4px;width:5px;height:10px;border:solid #1f9d63;border-width:0 2.5px 2.5px 0;transform:rotate(42deg)}
.dsn-main{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1 1 auto}
.dsn-title{font-size:15px;font-weight:650;line-height:1.45;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.dsn-body{font-size:13.5px;color:var(--dsw-alias-label-secondary,#5b6472);overflow-wrap:anywhere}
.dsn-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.dsn-btn{appearance:none;font:inherit;font-size:13px;line-height:1.45;padding:5px 12px;border-radius:8px;cursor:pointer;color:var(--dsw-alias-label-primary,#16181d);background:var(--dsw-alias-bg-layer-2,rgba(15,23,42,.06));border:1px solid var(--dsw-alias-border-l1,rgba(15,23,42,.1))}
.dsn-btn:hover{background:var(--dsw-alias-bg-overlay,rgba(15,23,42,.1))}
.dsn-dismiss{position:absolute;top:8px;right:8px;appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary,#5b6472);font-size:18px;line-height:1;padding:3px 7px;border-radius:7px;cursor:pointer}
.dsn-dismiss:hover{background:var(--dsw-alias-bg-layer-2,rgba(15,23,42,.08));color:var(--dsw-alias-label-primary,#16181d)}
@media (prefers-reduced-motion:reduce){.dsn-toast{animation:none}}
.dsn-row{display:flex;align-items:center;gap:16px;padding:16px 0;border-bottom:.5px solid var(--dsw-alias-border-l2,rgba(15,23,42,.12));flex-wrap:wrap}
.dsn-row-text{flex:1 1 260px;min-width:0;display:flex;flex-direction:column;gap:4px;padding-right:24px}
.dsn-row-title{font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary,#16181d)}
.dsn-row-desc{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#7a8290)}
.dsn-row-controls{display:flex;align-items:center;gap:22px;flex-wrap:wrap}
.dsn-toggle{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--dsw-alias-label-secondary,#5b6472)}
.dsn-switch{position:relative;flex:0 0 auto;appearance:none;width:40px;height:22px;border-radius:11px;border:1px solid var(--dsw-alias-border-l1,rgba(15,23,42,.16));background:var(--dsw-alias-bg-layer-2,rgba(15,23,42,.08));cursor:pointer;transition:background .16s ease,border-color .16s ease;padding:0}
.dsn-switch[aria-checked="true"]{background:var(--dsw-alias-brand-primary,#247bbf);border-color:var(--dsw-alias-brand-primary,#247bbf)}
.dsn-switch:disabled{opacity:.5;cursor:not-allowed}
.dsn-knob{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(15,23,42,.25);transition:transform .16s ease}
.dsn-switch[aria-checked="true"] .dsn-knob{transform:translateX(18px)}
`;

    function installStyles() {
      if (typeof document === 'undefined' || document.head === null) return;
      const style = document.createElement('style');
      style.setAttribute('data-plugin', 'dsh-session-notifier');
      style.textContent = CSS;
      document.head.append(style);
    }

    // ── 提示卡状态（模块级小型 store；React 侧只订阅，不持有真相） ───────────
    let toasts = [];
    let nextKey = 0;
    const listeners = new Set();
    const timers = new Map();

    function publish() {
      for (const listener of Array.from(listeners)) {
        try {
          listener();
        } catch (error) {
          console.error('[session-notifier] listener failed', error);
        }
      }
    }

    function subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }

    function clearTimer(key) {
      const timer = timers.get(key);
      if (timer !== undefined) {
        clearTimeout(timer);
        timers.delete(key);
      }
    }

    function dismissToast(key) {
      clearTimer(key);
      const next = toasts.filter((toast) => toast.key !== key);
      if (next.length === toasts.length) return;
      toasts = next;
      publish();
    }

    /** 关掉某会话的系统通知（点掉页面卡片时同步清掉系统托盘里的那条）。 */
    function closeSystemTag(sessionId) {
      const key = 'dsh-session-notifier:' + String(sessionId);
      const live = systemNotifications.get(key);
      if (live === undefined) return;
      systemNotifications.delete(key);
      try {
        live.close();
      } catch (error) {
        /* 已经被系统关掉 */
      }
    }

    /** 关掉某会话在页面里的卡片：从系统通知点进页面时调用，避免同一条提醒留两次。 */
    function dismissSessionToasts(sessionId) {
      const remaining = toasts.filter((toast) => toast.sessionId !== sessionId);
      if (remaining.length === toasts.length) return;
      for (const toast of toasts) {
        if (toast.sessionId === sessionId) clearTimer(toast.key);
      }
      toasts = remaining;
      publish();
      closeSystemTag(sessionId);
    }

    function pushToast(toast) {
      nextKey += 1;
      const entry = {
        key: nextKey,
        sessionId: toast.sessionId,
        title: toast.title,
        lifetime: toast.lifetime,
      };
      let next = toasts.concat(entry);
      while (next.length > MAX_TOASTS) {
        const dropped = next[0];
        next = next.slice(1);
        clearTimer(dropped.key);
      }
      toasts = next;
      publish();
      armTimer(entry);
    }

    /** 给一张卡片开始（或重新开始）倒计时。 */
    function armTimer(entry) {
      clearTimer(entry.key);
      // 常驻卡片不排计时器：用户回来之前它一直在。
      if (entry.lifetime <= 0) return;
      timers.set(entry.key, setTimeout(() => {
        timers.delete(entry.key);
        dismissToast(entry.key);
      }, Math.max(1000, entry.lifetime)));
    }

    /** 鼠标停到卡片上就不再倒计时：用户正要读它、点它，别在这时候消失。 */
    function holdToast(key) {
      clearTimer(key);
    }

    /** 鼠标离开后重新给满时长，而不是接着残余时间。 */
    function releaseToast(key) {
      const entry = toasts.find((item) => item.key === key);
      if (entry !== undefined) armTimer(entry);
    }

    function clearToasts() {
      for (const key of Array.from(timers.keys())) clearTimer(key);
      if (toasts.length === 0) return;
      toasts = [];
      publish();
    }

    // ── 静音开关（持久化在本机 localStorage） ────────────────────────────────
    function readMuted() {
      try {
        return window.localStorage.getItem(MUTE_STORAGE_KEY) === '1';
      } catch (error) {
        return false;
      }
    }

    let muted = readMuted();

    function setMuted(value) {
      muted = value === true;
      try {
        if (muted) window.localStorage.setItem(MUTE_STORAGE_KEY, '1');
        else window.localStorage.removeItem(MUTE_STORAGE_KEY);
      } catch (error) {
        /* 无痕模式等写入失败：仅本次生效 */
      }
      publish();
    }

    // ── 桌面通知开关（系统弹窗；同样持久化） ─────────────────────────────────
    function readSystemPref() {
      try {
        return window.localStorage.getItem(SYSTEM_STORAGE_KEY) !== '0';
      } catch (error) {
        return true;
      }
    }

    let systemWanted = readSystemPref();

    function setSystemWanted(value) {
      systemWanted = value === true;
      try {
        if (systemWanted) window.localStorage.removeItem(SYSTEM_STORAGE_KEY);
        else window.localStorage.setItem(SYSTEM_STORAGE_KEY, '0');
      } catch (error) {
        /* 仅本次生效 */
      }
      publish();
    }

    // ── 宿主服务入口（apply 时捕获，点击回调里再用） ─────────────────────────
    let rootContext;

    function service(name) {
      if (rootContext === undefined) return undefined;
      try {
        return rootContext.get(name);
      } catch (error) {
        return undefined;
      }
    }

    function openSession(sessionId) {
      if (sessionId === undefined || sessionId === null) return;
      const uiWorkspace = service('uiWorkspace');
      if (uiWorkspace === undefined || typeof uiWorkspace.openSession !== 'function') return;
      try {
        uiWorkspace.openSession(sessionId);
      } catch (error) {
        console.warn('[session-notifier] openSession failed', error);
      }
    }

    function listSnapshot() {
      const sessions = service('sessions');
      if (sessions === undefined || sessions.list === undefined) return undefined;
      try {
        return typeof sessions.list.getSnapshot === 'function' ? sessions.list.getSnapshot() : undefined;
      } catch (error) {
        return undefined;
      }
    }

    function rowOf(snapshot, sessionId) {
      if (snapshot === undefined || snapshot.byId === undefined) return undefined;
      return snapshot.byId[sessionId];
    }

    /** 这一行是否正被主视区展示（用户眼前打开的就是它）。 */
    function isMainViewRow(row) {
      if (row === undefined || row === null || row.retainedBy === undefined || row.retainedBy === null) return false;
      const mainView = row.retainedBy.mainView;
      return typeof mainView === 'number' && mainView > 0;
    }

    /** 客户端会话行的标题：durable title 优先，没有就不编造。 */
    function titleOf(row) {
      const title = row !== undefined ? row.title : undefined;
      return typeof title === 'string' && title.trim() !== '' ? title.trim() : undefined;
    }

    // ── 提示音（WebAudio 两声上行小铃） ───────────────────────────────────────
    let audioContext;

    function audioCtor() {
      if (typeof window === 'undefined') return undefined;
      return window.AudioContext !== undefined ? window.AudioContext : window.webkitAudioContext;
    }

    /** 用户任何一次交互时把音频上下文唤醒，避免浏览器自动播放策略静音。 */
    function unlockAudio() {
      const Ctor = audioCtor();
      if (typeof Ctor !== 'function') return;
      try {
        if (audioContext === undefined) audioContext = new Ctor();
        if (audioContext.state === 'suspended') {
          const resumed = audioContext.resume();
          if (resumed !== undefined && typeof resumed.catch === 'function') resumed.catch(() => {});
        }
      } catch (error) {
        /* 没有音频设备 / 策略禁止：保持静默，不影响其它提示 */
      }
    }

    function playChime() {
      unlockAudio();
      const context = audioContext;
      if (context === undefined) return;
      try {
        if (context.state === 'suspended') {
          const resumed = context.resume();
          if (resumed !== undefined && typeof resumed.catch === 'function') resumed.catch(() => {});
        }
        const start = context.currentTime + 0.01;
        const tones = [[784, 0], [1175, 0.14]];
        for (const [frequency, offset] of tones) {
          const at = start + offset;
          const oscillator = context.createOscillator();
          const gain = context.createGain();
          oscillator.type = 'sine';
          oscillator.frequency.setValueAtTime(frequency, at);
          gain.gain.setValueAtTime(0.0001, at);
          gain.gain.exponentialRampToValueAtTime(CHIME_GAIN, at + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.24);
          oscillator.connect(gain);
          gain.connect(context.destination);
          oscillator.start(at);
          oscillator.stop(at + 0.26);
        }
      } catch (error) {
        console.warn('[session-notifier] chime failed', error);
      }
    }

    // ── 系统通知 ─────────────────────────────────────────────────────────────
    /** 通知图标：运行时用 canvas 画一枚小方形徽标，避免额外的静态资源路由。 */
    let iconCache;
    function systemIcon() {
      if (iconCache !== undefined) return iconCache;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 128;
        canvas.height = 128;
        const g = canvas.getContext('2d');
        if (g === null) return (iconCache = undefined);
        g.fillStyle = '#247bbf';
        g.beginPath();
        if (typeof g.roundRect === 'function') g.roundRect(4, 4, 120, 120, 28);
        else g.rect(4, 4, 120, 120);
        g.fill();
        g.strokeStyle = '#ffffff';
        g.lineWidth = 14;
        g.lineCap = 'round';
        g.lineJoin = 'round';
        g.beginPath();
        g.moveTo(36, 66);
        g.lineTo(56, 86);
        g.lineTo(94, 44);
        g.stroke();
        iconCache = canvas.toDataURL('image/png');
      } catch (error) {
        iconCache = undefined;
      }
      return iconCache;
    }

    function systemState() {
      if (typeof window === 'undefined' || typeof window.Notification !== 'function') return 'unsupported';
      return window.Notification.permission;
    }

    function requestSystemPermission() {
      if (systemState() !== 'default') return;
      try {
        const result = window.Notification.requestPermission(() => {
          publish();
        });
        if (result !== undefined && typeof result.then === 'function') {
          result.then(() => {
            publish();
          }, () => {});
        }
      } catch (error) {
        console.warn('[session-notifier] requestPermission failed', error);
      }
    }

    /** 活着的系统通知：按 tag 存，方便用户点掉卡片时一并关闭。 */
    const systemNotifications = new Map();

    /** 发一条系统通知，返回是否真的发出去了（权限/开关/异常都算没发出去）。 */
    function notifySystem(title, body, sessionId) {
      if (systemWanted === false) return false;
      if (systemState() !== 'granted') return false;
      try {
        const tag = 'dsh-session-notifier:' + String(sessionId);
        const notification = new window.Notification(title, {
          body,
          // 每条会话一个 tag：不同会话的通知各自堆叠，同会话重发则替换。
          tag,
          // 声音由插件自己播（前台/静音都统一），避免与系统提示音叠响。
          silent: true,
          // 留在通知中心，直到用户点开或关掉。
          requireInteraction: true,
          icon: systemIcon(),
        });
        systemNotifications.set(tag, notification);
        notification.onclose = () => {
          systemNotifications.delete(tag);
        };
        notification.onclick = () => {
          // 从系统通知点进来：先把页面里同一会话的卡片收掉，同一条提醒不留两份。
          dismissSessionToasts(sessionId);
          try {
            window.focus();
          } catch (error) {
            /* 焦点失败的浏览器忽略 */
          }
          openSession(sessionId);
          notification.close();
          systemNotifications.delete(tag);
        };
        return true;
      } catch (error) {
        console.warn('[session-notifier] system notification failed', error);
        return false;
      }
    }

    // ── 用户是否正看着这个页面 ───────────────────────────────────────────────
    function userIsLooking() {
      if (typeof document === 'undefined') return false;
      if (document.visibilityState === 'hidden' || document.hidden === true) return false;
      try {
        return document.hasFocus() !== false;
      } catch (error) {
        return true;
      }
    }

    // ── 完成判定 ─────────────────────────────────────────────────────────────
    /** 观测到 running 的会话；只有先见过 running 才算「刚刚完成」。 */
    const runningSessions = new Set();

    /** 最近一次完成事件走了哪条通道，供控制台 state() 排查用。 */
    let lastEvent = null;

    function describe(channel, sessionId, title) {
      return {
        at: new Date().toISOString(),
        channel,
        sessionId: sessionId === undefined ? null : String(sessionId),
        title: title === undefined ? null : title,
      };
    }

    function handleStatus(sessionId, running) {
      if (running === true) {
        runningSessions.add(sessionId);
        return;
      }
      const seenRunning = runningSessions.delete(sessionId);
      const row = rowOf(listSnapshot(), sessionId);
      if (row === undefined) return; // 未在当前列表里（子代理会话目录外）：不提示
      if (row.origin === 'subagent' || row.parentId !== undefined) return; // 子代理不打扰
      // 页面是这一轮中途加载的：列表行仍是 running 说明刚刚跑完，同样提示。
      if (seenRunning === false && row.running !== true) return;
      // 用户正开着这个会话：只留一声提示音，不再额外弹卡片/系统通知。
      const watched = isMainViewRow(row) && userIsLooking();
      announce(sessionId, titleOf(row), watched);
    }

    /** 控制台调试入口：走一遍与真实完成相同的三条通道（界面上没有测试按钮）。 */
    function previewNotification() {
      const title = translate('testTitle');
      pushToast({ sessionId: null, title, lifetime: TOAST_LIFETIME_MS });
      if (muted === false) playChime();
      notifySystem(title, translate('body'), 'preview');
    }

    function announce(sessionId, title, watched) {
      if (muted === false) playChime();
      // 正看着这个会话：内容就在眼前，只响一声，卡片和系统通知都不弹。
      if (watched === true) {
        lastEvent = describe('chime-only', sessionId, title);
        return;
      }
      // 页面看不见（切标签页/切应用/最小化）：优先系统通知；发不出去就留一张卡片兜底，
      // 否则「页面在后台 + 没给通知权限」会变成完全静默。
      if (userIsLooking() === false) {
        const delivered = notifySystem(
          title !== undefined ? title : translate('title'),
          translate('body'),
          sessionId,
        );
        if (delivered !== true) {
          // 后台兜底卡片常驻：用户切回来时它还在，不会因为离开久一点就消失。
          pushToast({ sessionId, title, lifetime: 0 });
        }
        lastEvent = describe(delivered === true ? 'system' : 'toast-fallback', sessionId, title);
        return;
      }
      pushToast({ sessionId, title, lifetime: TOAST_LIFETIME_MS });
      lastEvent = describe('toast', sessionId, title);
    }

    // ── 视图 ─────────────────────────────────────────────────────────────────
    function Toast(props) {
      const tr = props.tr;
      const item = props.item;
      const stop = (action) => (event) => {
        event.stopPropagation();
        action();
      };
      const buttons = [
        h('button', {
          key: 'open',
          type: 'button',
          className: 'dsn-btn',
          onClick: stop(() => {
            openSession(item.sessionId);
            dismissToast(item.key);
            closeSystemTag(item.sessionId);
          }),
        }, tr('open')),
        h('button', {
          key: 'mute',
          type: 'button',
          className: 'dsn-btn',
          onClick: stop(() => {
            setMuted(props.muted === false);
          }),
        }, props.muted ? tr('unmute') : tr('mute')),
      ];
      if (props.system === 'default') {
        buttons.push(h('button', {
          key: 'system',
          type: 'button',
          className: 'dsn-btn',
          onClick: stop(() => {
            requestSystemPermission();
          }),
        }, tr('enableSystem')));
      }
      return h('div', {
        className: 'dsn-toast',
        role: 'status',
        title: tr('open'),
        onMouseEnter: () => holdToast(item.key),
        onMouseLeave: () => releaseToast(item.key),
        onClick: () => {
          openSession(item.sessionId);
          dismissToast(item.key);
          closeSystemTag(item.sessionId);
        },
      },
        h('span', { className: 'dsn-icon', 'aria-hidden': 'true' }),
        h('span', { className: 'dsn-main' },
          h('span', { className: 'dsn-title' }, item.title !== undefined ? item.title : tr('title')),
          h('span', { className: 'dsn-body' }, tr('body')),
          h('span', { className: 'dsn-actions' }, buttons),
        ),
        h('button', {
          type: 'button',
          className: 'dsn-dismiss',
          'aria-label': tr('dismiss'),
          title: tr('dismiss'),
          onClick: stop(() => {
            dismissToast(item.key);
          }),
        }, '×'),
      );
    }

    /** 组件用的取词：locale 服务优先（界面语言以它为准），插槽 t 只作补充。 */
    function makeTranslator(props) {
      return (key) => {
        const value = translate(key);
        if (value !== key) return value;
        if (props !== undefined && typeof props.t === 'function') {
          try {
            const seated = props.t(key);
            if (typeof seated === 'string' && seated !== '') return seated;
          } catch (error) {
            /* 忽略插槽 t 的异常 */
          }
        }
        return value;
      };
    }

    function Notifier(props) {
      // 订阅模块级 store：提示增删、静音变化、通知授权都触发重渲染。
      const [, forceRender] = React.useReducer((revision) => revision + 1, 0);
      React.useEffect(() => subscribe(() => {
        forceRender();
      }), []);
      const items = toasts;
      if (items.length === 0) return null;
      const tr = makeTranslator(props);
      const state = systemState();
      return h('div', {
        className: 'dsn-stack',
        role: 'region',
        'aria-live': 'polite',
        'aria-label': tr('title'),
      }, items.map((item) => h(Toast, {
        key: item.key,
        item,
        tr,
        muted,
        system: state,
      })));
    }

    /** 设置行里的开关按钮（role=switch，纯样式自绘）。 */
    function Switch(props) {
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': props.checked ? 'true' : 'false',
        className: 'dsn-switch',
        disabled: props.disabled === true,
        title: props.title,
        onClick: (event) => {
          event.preventDefault();
          event.stopPropagation();
          props.onToggle();
        },
      }, h('span', { className: 'dsn-knob', 'aria-hidden': 'true' }));
    }

    /** 设置 → 通用 → 完成提醒：提示音与桌面通知两个开关。 */
    function SettingsRow() {
      const tr = makeTranslator(undefined);
      const [, forceRender] = React.useReducer((revision) => revision + 1, 0);
      React.useEffect(() => subscribe(() => {
        forceRender();
      }), []);
      const state = systemState();
      const systemOn = systemWanted !== false && state === 'granted';
      const systemHint = state === 'denied' ? tr('systemBlocked') : (state === 'unsupported' ? tr('systemUnsupported') : undefined);
      return h('div', { className: 'dsn-row' },
        h('div', { className: 'dsn-row-text' },
          h('div', { className: 'dsn-row-title' }, tr('settingsTitle')),
          h('div', { className: 'dsn-row-desc' }, tr('settingsDesc')),
        ),
        h('div', { className: 'dsn-row-controls' },
          h('div', { className: 'dsn-toggle', key: 'sound' },
            h('span', null, tr('soundLabel')),
            h(Switch, {
              checked: muted === false,
              onToggle: () => {
                setMuted(muted === false);
              },
            }),
          ),
          h('div', { className: 'dsn-toggle', key: 'system' },
            h('span', null, tr('systemLabel')),
            h(Switch, {
              checked: systemOn,
              disabled: state === 'denied' || state === 'unsupported',
              title: systemHint,
              onToggle: () => {
                if (state === 'default') {
                  requestSystemPermission();
                  setSystemWanted(true);
                  return;
                }
                setSystemWanted(systemOn === false);
              },
            }),
          ),
        ),
      );
    }

    // ── 插件装配 ─────────────────────────────────────────────────────────────
    function apply(ctx) {
      rootContext = ctx;
      const slots = ctx.get('slots');
      if (slots === undefined) return;

      installStyles();

      const locale = ctx.get('locale');
      if (locale !== undefined && typeof locale.register === 'function') {
        ctx.effect(() => locale.register(NAMESPACE, STRINGS), 'session-notifier: dictionaries');
      }
      // 切语言时让已经显示的提示就地换文案。
      ctx.effect(() => ctx.on('locale/change', () => {
        publish();
      }), 'session-notifier: locale refresh');

      // 用户第一次点/按键时唤醒音频上下文，否则后台完成时可能被自动播放策略吞掉。
      ctx.effect(() => {
        if (typeof document === 'undefined') return () => {};
        let permissionAsked = false;
        const unlock = () => {
          unlockAudio();
          if (permissionAsked === false && systemWanted && systemState() === 'default') {
            permissionAsked = true;
            requestSystemPermission();
          }
        };
        document.addEventListener('pointerdown', unlock, { capture: true, passive: true });
        document.addEventListener('keydown', unlock, { capture: true });
        return () => {
          document.removeEventListener('pointerdown', unlock, { capture: true });
          document.removeEventListener('keydown', unlock, { capture: true });
        };
      }, 'session-notifier: audio unlock');

      // 宿主 → 客户端的会话运行状态推送：只在 remote 服务就绪后订阅。
      ctx.inject(['remote'], (scope) => {
        const stop = scope.remote.$on('api-session/status', (sessionId, running) => {
          handleStatus(sessionId, running);
        });
        scope.effect(() => stop, 'session-notifier: session status');

        scope.slots.inject('shell.overlay', () => scope.slots.register({
          name: 'shell.overlay',
          id: 'session-notifier',
          order: 900,
          locale: NAMESPACE,
        }, Notifier));

        // 设置 → 通用里的两行开关；槽位缺失时只是没有设置入口，不影响提醒。
        try {
          const releaseSettings = scope.slots.inject('settings.general.item', () => scope.slots.register({
            name: 'settings.general.item',
            id: 'session-notifier',
            order: 21,
          }, SettingsRow));
          if (typeof releaseSettings === 'function') {
            scope.effect(() => releaseSettings, 'session-notifier: settings row');
          }
        } catch (error) {
          console.warn('[session-notifier] settings row unavailable', error);
        }
      });

      // 方便排查：控制台里 __dshSessionNotifier.preview() 可随时触发一次完整提醒。
      if (typeof window !== 'undefined') {
        window.__dshSessionNotifier = {
          preview: previewNotification,
          state: () => ({
            muted,
            systemWanted,
            permission: systemState(),
            visible: userIsLooking(),
            toasts: toasts.length,
            lastEvent,
          }),
        };
      }

      ctx.effect(() => () => {
        clearToasts();
        if (typeof window !== 'undefined' && window.__dshSessionNotifier !== undefined) {
          delete window.__dshSessionNotifier;
        }
      }, 'session-notifier: pending toasts');
    }

    exports.apply = apply;
    exports.inject = ['slots'];

    return module.exports;
  },
});
