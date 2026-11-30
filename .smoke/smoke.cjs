/*
 * 离线冒烟测试：在 Node 里用最小 DOM 桩 + 真实 React 跑一遍客户端半，
 * 验证「注册插槽 → 收到完成事件 → 渲染中文提示卡 → 设置行渲染」这条链路不抛错。
 * 不是浏览器替代品：样式/音频/真实推送仍需在 GUI 里肉眼验证。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const React = require('react');
const ReactDOMServer = require('react-dom/server');

const clientPath = path.join(__dirname, '..', 'lib', 'client.js');

// ── 最小 DOM 桩 ──────────────────────────────────────────────────────────────
const styleEls = [];
const documentStub = {
  documentElement: { lang: 'zh-CN' },
  head: { append(el) { styleEls.push(el); }, removeChild() {} },
  title: '',
  hidden: false,
  visibilityState: 'visible',
  hasFocus: () => false,
  addEventListener() {},
  removeEventListener() {},
  createElement(tag) {
    return {
      tagName: tag.toUpperCase(),
      textContent: '',
      width: 0,
      height: 0,
      setAttribute() {},
      append() {},
      getContext: () => null,
      toDataURL: () => 'data:image/png;base64,',
    };
  },
};

const localStorageStore = new Map();
const localStorage = {
  getItem: (k) => (localStorageStore.has(k) ? localStorageStore.get(k) : null),
  setItem: (k, v) => { localStorageStore.set(k, String(v)); },
  removeItem: (k) => { localStorageStore.delete(k); },
};

const notifications = [];
class FakeNotification {
  constructor(title, options) {
    this.title = title;
    this.options = options;
    notifications.push(this);
    this.onclick = null;
    this.closed = false;
  }
  close() { this.closed = true; }
  static permission = 'granted';
  static requestPermission() { return Promise.resolve('granted'); }
}

let chimeCount = 0;
class FakeAudioContext {
  constructor() { this.currentTime = 0; this.state = 'running'; this.destination = {}; }
  createOscillator() {
    return {
      type: 'sine',
      frequency: { setValueAtTime() {} },
      connect() {},
      start() { chimeCount += 0.5; },
      stop() {},
    };
  }
  createGain() {
    return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} };
  }
  resume() { return Promise.resolve(); }
}

const sandbox = {};
sandbox.globalThis = sandbox;
sandbox.window = sandbox;
sandbox.document = documentStub;
sandbox.navigator = { language: 'zh-CN', language_: 'zh-CN' };
sandbox.console = console;
sandbox.setTimeout = setTimeout;
sandbox.clearTimeout = clearTimeout;
sandbox.localStorage = localStorage;
sandbox.Notification = FakeNotification;
sandbox.AudioContext = FakeAudioContext;
sandbox.__ModuleLoader__ = {
  load(entry) { sandbox.__entry = entry; },
};

vm.createContext(sandbox);
const code = fs.readFileSync(clientPath, 'utf8');
vm.runInContext(code, sandbox, { filename: clientPath });

if (sandbox.__entry === undefined) throw new Error('bundle did not call __ModuleLoader__.load');

// 加载器只会喂平台模块：除 react 外一律拒答，正好验证「不依赖其他包」。
const exportsObject = sandbox.__entry.factory((name) => {
  if (name === 'react') return React;
  throw new Error('client-modules: require("' + name + '") missed the module table');
});

const h = React.createElement;

// ── 假上下文 ────────────────────────────────────────────────────────────────
const registered = [];
const injectedSlots = [];
const listeners = new Map();
const effects = [];

const openedSessions = [];

const slots = {
  inject(name, cb) {
    injectedSlots.push(name);
    return cb();
  },
  register(options, component) {
    registered.push({ options, component });
    return () => {};
  },
};

const sessionsState = { ids: [], byId: {} };
const sessionService = { list: { getSnapshot: () => sessionsState } };

const locale = {
  register() { return () => {}; },
  getSnapshot: () => ({ active: 'zh' }),
  bind: () => (key) => key,
};

const ctx = {
  get(name) {
    if (name === 'slots') return slots;
    if (name === 'sessions') return sessionService;
    if (name === 'locale') return locale;
    if (name === 'uiWorkspace') return { openSession: (id) => openedSessions.push(id) };
    return undefined;
  },
  on() { return () => {}; },
  effect(fn) { const dispose = fn(); if (typeof dispose === 'function') effects.push(dispose); return dispose; },
  inject(_names, callback) {
    return callback({
      slots,
      remote: { $on(event, listener) { listeners.set(event, listener); return () => listeners.delete(event); } },
      effect(fn) { const dispose = fn(); if (typeof dispose === 'function') effects.push(dispose); return dispose; },
    });
  },
};

exportsObject.apply(ctx);

const assert = (cond, message) => {
  if (!cond) throw new Error('ASSERT FAILED: ' + message);
  console.log('  ok  ' + message);
};

console.log('[1] 插槽注册');
const overlay = registered.find((r) => r.options.name === 'shell.overlay');
const settings = registered.find((r) => r.options.name === 'settings.general.item');
assert(overlay !== undefined, 'shell.overlay 注册了提示卡');
assert(settings !== undefined, 'settings.general.item 注册了设置行');
assert(styleEls.length === 1 && styleEls[0].tagName === 'STYLE', '注入了唯一的 <style>');
assert(listeners.has('api-session/status'), '订阅了 api-session/status');

console.log('[2] 完成事件 → 提示卡');
documentStub.hasFocus = () => true;
sessionsState.byId.s1 = {
  id: 's1',
  title: '重构认证模块',
  running: false,
  retainedBy: { mainView: 0 },
};
const statusListener = listeners.get('api-session/status');
statusListener('s1', true);
statusListener('s1', false);

const notifierHtml = ReactDOMServer.renderToStaticMarkup(h(overlay.component, { t: (k) => k }));
assert(notifierHtml.includes('重构认证模块'), '提示卡显示会话标题');
assert(notifierHtml.includes('有一个会话已完成，点击查看结果。'), '提示卡正文是中文');
assert(notifierHtml.includes('打开会话') && notifierHtml.includes('静音'), '提示卡按钮是中文');
assert(notifications.length === 0, '页面在眼前时不发系统通知（避免与卡片重复）');

console.log('[3] 子代理过滤');
notifications.length = 0;
sessionsState.byId.s2 = { id: 's2', title: '子代理任务', running: false, origin: 'subagent', retainedBy: { mainView: 0 } };
statusListener('s2', true);
statusListener('s2', false);
assert(notifications.length === 0, '子代理会话不提示');

console.log('[4] 看别的会话 / 看本会话');
documentStub.hasFocus = () => true;
documentStub.title = '主视区会话 — DeepSeek';
sessionsState.byId.s3 = { id: 's3', title: '主视区会话', running: false, retainedBy: { mainView: 1 } };
sessionsState.byId.s4 = { id: 's4', title: '另一个会话', running: false, retainedBy: { mainView: 0 } };

// 4a 前台看的是 s3，完成的是 s4：正常弹卡片
statusListener('s4', true);
statusListener('s4', false);
const otherHtml = ReactDOMServer.renderToStaticMarkup(h(overlay.component, { t: (k) => k }));
assert(otherHtml.includes('另一个会话'), '完成的是别的会话时照常弹卡片');
assert(notifications.length === 0, '前台且不看的会话不发系统通知');

// 4b 前台看的正是 s3，完成的是 s3：只响铃，不弹卡片、不发通知
const beforeChime = chimeCount;
statusListener('s3', true);
statusListener('s3', false);
const watchedHtml = ReactDOMServer.renderToStaticMarkup(h(overlay.component, { t: (k) => k }));
assert(!watchedHtml.includes('主视区会话'), '正看着的会话完成时不弹卡片');
assert(notifications.length === 0, '正看着的会话完成时不发系统通知');
assert(chimeCount > beforeChime, '正看着的会话完成时仍然响一声');
assert(documentStub.title === '主视区会话 — DeepSeek', '不改写页面标题');

console.log('[5] 后台完成 → 只发系统通知');
documentStub.hasFocus = () => false;
notifications.length = 0;
statusListener('s3', true);
statusListener('s3', false);
assert(notifications.length === 1, '页面失焦时发系统通知');
assert(notifications[0].options.silent === true, '系统通知静音标记正确（由插件统一出声）');
const backgroundHtml = ReactDOMServer.renderToStaticMarkup(h(overlay.component, { t: (k) => k }));
assert(!backgroundHtml.includes('主视区会话'), '页面看不见时不再弹页面卡片');

const liveNotification = notifications[0];
assert(typeof liveNotification.onclick === 'function', '系统通知挂了点击回调');
openedSessions.length = 0;
liveNotification.onclick();
assert(liveNotification.closed === true, '点击后系统通知自身关闭');
assert(openedSessions.includes('s3'), '点击后跳转到该会话');
const afterClickHtml = ReactDOMServer.renderToStaticMarkup(h(overlay.component, { t: (k) => k }));
assert(afterClickHtml.includes('另一个会话'), '前台其它会话的卡片不受影响');

console.log('[6] 设置行');
const settingsHtml = ReactDOMServer.renderToStaticMarkup(h(settings.component, {}));
assert(settingsHtml.includes('完成提醒'), '设置行标题是中文');
assert(settingsHtml.includes('提示音') && settingsHtml.includes('桌面通知'), '两个开关都在');
assert(settingsHtml.includes('aria-checked="true"'), '默认开启');
assert(!settingsHtml.includes('试一下'), '设置行不再有「试一下」按钮');

console.log('[7] 卸载清理');
for (const dispose of effects) dispose();
console.log('  ok  ' + effects.length + ' 个清理函数可调用');

console.log('\nSMOKE-OK');
