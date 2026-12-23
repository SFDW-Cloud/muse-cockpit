'use strict';

const state = {
  runtime: null,
  gateway: null,
  instances: [],
  proxies: [],
  snapshots: [],
  logs: [],
  snippets: null,
  agents: [],
};

const uiState = {
  activeTab: 'accounts',
  accountFilter: 'all', // 'all' | 'saved' | 'running'
  logFilter: 'all', // 'all' | 'ai' | 'ui' | 'proxy' | 'account' | 'chat'
  expandAllTech: false,
  expandedLogIds: new Set(),
  chatSelectedIds: new Set(),
  chatInitialized: false,
  showUninstalledAgents: false,
};

const renderCache = {
  accounts: '',
  protoMini: '',
  protoProxies: '',
  proxies: '',
  chatTiles: '',
  chatWorkspaceKey: '',
  logs: '',
  fullLogs: '',
  snippets: '',
  agents: '',
};

let currentProtoFlowId = '';
let refreshInFlight = false;
let embedResizeObserver = null;
let embedSyncQueued = false;
let embedPendingForce = false;
let lastEmbedSig = '';
let batchPreviewTimer = null;
let batchPreviewBusy = false;
const batchFrameCache = new Map();
const batchConvCache = new Map();

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatLoc(loc) {
  const map = { US: '美国', JP: '日本', SG: '新加坡', HK: '香港', GB: '英国', DE: '德国', KR: '韩国', TW: '台湾' };
  return map[loc] ? `${map[loc]} (${loc})` : (loc || '');
}

function shortLocBadge(loc) {
  const map = { US: 'US · 美国', JP: 'JP · 日本', SG: 'SG · 新加坡', HK: 'HK · 香港', GB: 'GB · 英国', DE: 'DE · 德国', KR: 'KR · 韩国', TW: 'TW · 台湾' };
  return map[loc] || (loc ? String(loc) : '');
}

function maskProxyUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return '本地直连';
  if (/^(ss|vless|vmess|trojan|hy2|hysteria2|tuic):\/\//i.test(raw)) {
    const scheme = raw.split('://')[0].toUpperCase();
    const matched = state.proxies.find((p) => p.url === raw);
    return matched ? `${scheme} · ${matched.lastIp || matched.displayEndpoint}` : `${scheme} 加密节点`;
  }
  return raw.replace(/^([a-zA-Z0-9+.-]+:\/\/[^:/@]+):([^@]+)@/, '$1:***@');
}

function shortCountryName(loc) {
  const map = { US: '美国', JP: '日本', SG: '新加坡', HK: '香港', GB: '英国', DE: '德国', KR: '韩国', TW: '台湾' };
  return map[loc] || (loc ? String(loc) : '');
}

function formatProxyPublicIpLabel(p) {
  const country = shortCountryName(p.lastLoc);
  if (p.lastIp) {
    return `${p.name} — ${p.lastIp}${country ? ` (${country})` : ''}`;
  }
  const host = String(p.host || '').trim();
  if (host && !/^(127\.0\.0\.1|localhost)$/i.test(host)) {
    return `${p.name} — ${p.displayEndpoint || host}`;
  }
  return `${p.name} — 待测速获取公网 IP`;
}

function formatBoundProxyCardDisplay(inst) {
  const raw = String(inst.proxy || '').trim();
  if (!raw) return '本地直连';
  const matched = state.proxies.find((p) => p.url === raw);
  const realIp = (matched && matched.lastIp) || inst.lastExitIp || '';
  const country = shortCountryName((matched && matched.lastLoc) || inst.lastExitLoc);
  if (matched) {
    if (realIp) return `${matched.name} — ${realIp}${country ? ` (${country})` : ''}`;
    if (matched.host && !/^(127\.0\.0\.1|localhost)$/i.test(matched.host)) {
      return `${matched.name} — ${matched.host}`;
    }
    return matched.name;
  }
  if (realIp) {
    return `${realIp}${country ? ` (${country})` : ''}`;
  }
  if (!/127\.0\.0\.1|localhost/i.test(raw)) {
    return maskProxyUrl(raw);
  }
  return '独立代理线路';
}

function buildSingleProxySelectOptionsHtml(selectedUrl = '') {
  const cleanSel = String(selectedUrl || '').trim();
  let hasMatch = !cleanSel;
  const opts = state.proxies.map((p) => {
    const isSel = cleanSel && p.url === cleanSel;
    if (isSel) hasMatch = true;
    return `<option value="${esc(p.url)}" ${isSel ? 'selected' : ''}>${esc(formatProxyPublicIpLabel(p))}</option>`;
  });
  let head = `<option value="" ${!cleanSel ? 'selected' : ''}>本地直连（使用本机网络直接连接）</option>`;
  if (cleanSel && !hasMatch) {
    head += `<option value="${esc(cleanSel)}" selected>当前绑定线路</option>`;
  }
  return head + opts.join('');
}

function notify(msg, kind = 'ok') {
  const box = document.getElementById('toastBox');
  const el = document.createElement('div');
  el.className = `toast-item ${kind}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3600);
}

// ------------------------- Native 1:1 Win32 SetParent Child Window Embedding -------------------------
function isOverlayModalOpen() {
  const m1 = !document.getElementById('modalBackdrop').classList.contains('hidden');
  const m2 = !document.getElementById('confirmBackdrop').classList.contains('hidden');
  return m1 || m2;
}

function computeDesiredEmbedSlots() {
  // Native 1:1 borderless owner embedding ONLY activates when a single instance is selected!
  // Multi-select (>=2) uses 16:9 landscape preview + latest reply cards with background hidden native windows.
  if (uiState.activeTab !== 'chat' || isOverlayModalOpen() || uiState.chatSelectedIds.size !== 1) {
    return [];
  }
  const slotEls = document.querySelectorAll('.native-embed-slot[data-embed-id]');
  const slots = [];
  slotEls.forEach((el) => {
    const id = el.getAttribute('data-embed-id');
    const inst = state.instances.find((x) => x.id === id);
    if (!inst || !inst.running) return;
    const rect = el.getBoundingClientRect();
    if (rect.width < 60 || rect.height < 60) return;
    // Pass CSS DIP coordinates so Electron mainWindow.getContentBounds() + screen.dipToScreenRect()
    // computes exact physical screen pixels under any DPI scale (100% / 125% / 150% / 200%)!
    slots.push({
      instanceId: id,
      cssX: rect.left,
      cssY: rect.top,
      cssW: rect.width,
      cssH: rect.height,
    });
  });
  return slots;
}

function scheduleEmbedSync(force = false) {
  if (force) embedPendingForce = true;
  if (embedSyncQueued) return;
  embedSyncQueued = true;
  requestAnimationFrame(async () => {
    embedSyncQueued = false;
    const forceNow = embedPendingForce;
    embedPendingForce = false;
    const slots = computeDesiredEmbedSlots();
    const sig = JSON.stringify(slots);
    if (!forceNow && sig === lastEmbedSig) return;
    lastEmbedSig = sig;
    await window.cockpit.syncEmbedSlots(slots, forceNow);
    // Secondary post-layout verification tick when switching single-select instance so 1st/2nd/Nth window NEVER misses layout bounds!
    if (forceNow && uiState.activeTab === 'chat' && uiState.chatSelectedIds.size === 1 && slots.length === 0) {
      setTimeout(() => scheduleEmbedSync(true), 70);
    }
  });
}

window.addEventListener('resize', () => scheduleEmbedSync(false));

// ------------------------- Modal & Custom Dark Confirm -------------------------
function openModal(title, html, widthPx = 480) {
  document.getElementById('modalTitle').textContent = title;
  document.getElementById('modalBody').innerHTML = html;
  const box = document.querySelector('.modal-box');
  if (box) box.style.width = `${widthPx}px`;
  document.getElementById('modalBackdrop').classList.remove('hidden');
  scheduleEmbedSync(true);
}

function closeModal() {
  document.getElementById('modalBackdrop').classList.add('hidden');
  scheduleEmbedSync(true);
}

document.getElementById('modalCloseBtn').addEventListener('click', closeModal);
document.getElementById('modalBackdrop').addEventListener('click', (e) => {
  if (e.target.id === 'modalBackdrop') closeModal();
});

let pendingConfirmResolve = null;

function askConfirm({ title = '确认操作', message = '', okText = '确定', danger = true } = {}) {
  return new Promise((resolve) => {
    if (pendingConfirmResolve) pendingConfirmResolve(false);
    pendingConfirmResolve = resolve;
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmMessage').textContent = message;
    const okBtn = document.getElementById('confirmOkBtn');
    okBtn.textContent = okText;
    okBtn.className = danger ? 'btn btn-danger' : 'btn btn-primary';
    document.getElementById('confirmBackdrop').classList.remove('hidden');
    scheduleEmbedSync(true);
  });
}

function settleConfirm(val) {
  document.getElementById('confirmBackdrop').classList.add('hidden');
  if (pendingConfirmResolve) {
    const fn = pendingConfirmResolve;
    pendingConfirmResolve = null;
    fn(val);
  }
  scheduleEmbedSync(true);
}

document.getElementById('confirmCancelBtn').addEventListener('click', () => settleConfirm(false));
document.getElementById('confirmOkBtn').addEventListener('click', () => settleConfirm(true));
document.getElementById('confirmBackdrop').addEventListener('click', (e) => {
  if (e.target.id === 'confirmBackdrop') settleConfirm(false);
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!document.getElementById('confirmBackdrop').classList.contains('hidden')) {
      settleConfirm(false);
    } else if (!document.getElementById('modalBackdrop').classList.contains('hidden')) {
      closeModal();
    }
  }
});

// ------------------------- Navigation & Interactive Stat Filter Cards -------------------------
function switchTab(tabName) {
  uiState.activeTab = tabName;
  document.querySelectorAll('.nav-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabName);
    b.blur();
  });
  document.querySelectorAll('.page').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabName}`));

  if (tabName === 'chat') {
    ensureChatSelectionValid();
    renderChatPage(true);
  } else {
    stopBatchPreviewLoop();
    scheduleEmbedSync(true);
  }
}

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

// Top 4 Interactive Stat Cards on Page 1
function setAccountFilter(filterMode) {
  uiState.accountFilter = filterMode;
  ['cardFilterAll', 'cardFilterSaved', 'cardFilterRunning'].forEach((cid) => {
    const el = document.getElementById(cid);
    if (el) {
      el.classList.toggle('active', el.dataset.filter === filterMode);
      el.blur();
    }
  });
  renderCache.accounts = '';
  renderAccountsHome();
}

document.getElementById('cardFilterAll').addEventListener('click', () => setAccountFilter('all'));
document.getElementById('cardFilterSaved').addEventListener('click', () => setAccountFilter('saved'));
document.getElementById('cardFilterRunning').addEventListener('click', () => setAccountFilter('running'));
document.getElementById('btnResetFilter').addEventListener('click', () => setAccountFilter('all'));
document.getElementById('cardJumpProxies').addEventListener('click', (e) => {
  e.currentTarget.blur();
  switchTab('proxies');
});

document.getElementById('btnGoProtocol').addEventListener('click', () => openProtocolForNew());

function openProtocolForNew() {
  document.getElementById('pTargetInstanceId').value = '';
  document.getElementById('pAccountName').value = '';
  document.getElementById('pEmail').value = '';
  document.getElementById('pPassword').value = '';
  document.getElementById('pOtpCode').value = '';
  document.getElementById('pProxySelect').value = '';
  currentProtoFlowId = '';
  document.getElementById('protoStepBadge').textContent = '等待登录';
  document.getElementById('protoStepBadge').className = 'badge';
  switchTab('protocol');
}

window.uiJumpProtocolForInstance = (id) => {
  const inst = state.instances.find((x) => x.id === id);
  if (!inst) return;
  document.getElementById('pTargetInstanceId').value = inst.id;
  document.getElementById('pAccountName').value = inst.name || '';
  renderCache.protoProxies = '';
  renderProtocolSideInfo();
  document.getElementById('pProxySelect').value = inst.proxy || '';
  document.getElementById('pEmail').value = inst.accountLabel || '';
  document.getElementById('pPassword').value = '';
  document.getElementById('pOtpCode').value = '';
  currentProtoFlowId = '';
  document.getElementById('protoStepBadge').textContent = `绑定到: ${inst.name}`;
  document.getElementById('protoStepBadge').className = 'badge amber';
  switchTab('protocol');
};

window.uiEnterNativeEmbed = (id) => {
  uiState.chatSelectedIds = new Set([id]);
  uiState.chatInitialized = true;
  switchTab('chat');
};

// ------------------------- Realtime Push Sync -------------------------
function applyIncomingData(data) {
  if (!data) return;
  Object.assign(state, data);

  const validIds = new Set(state.instances.map((x) => x.id));
  for (const id of Array.from(uiState.chatSelectedIds)) {
    if (!validIds.has(id)) uiState.chatSelectedIds.delete(id);
  }
  renderUI();
  scheduleEmbedSync(false);
}

window.cockpit.onPushUpdate((payload) => {
  applyIncomingData(payload);
});

async function refreshState(probeLive = false) {
  if (refreshInFlight) return;
  refreshInFlight = true;
  try {
    const res = await window.cockpit.overview(probeLive);
    if (res.ok) applyIncomingData(res.data);
  } finally {
    refreshInFlight = false;
  }
}

function isTrulyAuthenticated(inst) {
  if (inst.running) {
    return inst.authState === 'signed_in';
  }
  return Boolean(inst.hasSavedAuth);
}

function renderUI() {
  const runningList = state.instances.filter((x) => x.running);
  const savedAuthList = state.instances.filter((x) => isTrulyAuthenticated(x));

  document.getElementById('badgeAccounts').textContent = `${runningList.length}/${state.instances.length}`;
  document.getElementById('badgeProxies').textContent = String(state.proxies.length);
  document.getElementById('badgeLogs').textContent = String((state.logs || []).length);
  const installedAgents = (state.agents || []).filter((a) => a.installed);
  const connectedAgents = (state.agents || []).filter((a) => a.connected);
  const badgeAgentsEl = document.getElementById('badgeAgents');
  if (badgeAgentsEl) {
    badgeAgentsEl.textContent = `${connectedAgents.length}/${installedAgents.length}`;
    badgeAgentsEl.className = connectedAgents.length > 0 ? 'count-pill' : 'count-pill muted';
  }

  document.getElementById('sumTotal').textContent = String(state.instances.length);
  document.getElementById('sumSaved').textContent = String(savedAuthList.length);
  document.getElementById('sumRunning').textContent = `${runningList.length} / ${state.instances.length}`;
  document.getElementById('sumProxies').textContent = String(state.proxies.length);

  const gw = state.gateway || {};
  document.getElementById('gatewayDot').className = `status-dot ${gw.running ? 'online' : ''}`;
  document.getElementById('gatewayText').textContent = gw.running
    ? `实时同步在线 · 本地服务 127.0.0.1:${gw.port}`
    : '实时同步在线';

  const rt = state.runtime || {};
  const ver = rt.meta?.sourceVersion || rt.officialInstall?.version || '6.39.200.0';
  document.getElementById('runtimeInfoText').textContent = rt.ready
    ? `已内置 Muse 桌面端 v${ver}（免安装直接可用）`
    : '正在准备桌面组件...';

  renderAccountsHome();
  renderProtocolSideInfo();
  renderProxiesSection();
  if (uiState.activeTab === 'chat') {
    ensureChatSelectionValid();
    renderChatPage(false);
  }
  renderConnectSection();
  renderLogsSection();
}

// ------------------------- PAGE 1: Accounts & Multi-Open (Filtered + Accurate Auth Status) -------------------------
function renderAccountsHome() {
  const sig = JSON.stringify({
    flt: uiState.accountFilter,
    list: state.instances.map((i) => [
      i.id, i.name, i.running, i.desktopVisible, i.windowMode, i.authState, i.hasSavedAuth, i.isDefault,
      i.accountLabel, i.userId, i.proxy, i.lastExitIp, i.lastExitLoc,
    ]),
  });
  if (sig === renderCache.accounts) return;
  renderCache.accounts = sig;

  let filtered = state.instances;
  const noticeBar = document.getElementById('filterNoticeBar');
  const noticeText = document.getElementById('filterNoticeText');

  if (uiState.accountFilter === 'saved') {
    filtered = state.instances.filter((x) => isTrulyAuthenticated(x));
    noticeBar.classList.remove('hidden');
    noticeText.textContent = `当前筛选：已保存有效登录态的账号（共 ${filtered.length} 个）`;
  } else if (uiState.accountFilter === 'running') {
    filtered = state.instances.filter((x) => x.running);
    noticeBar.classList.remove('hidden');
    noticeText.textContent = `当前筛选：正在运行的实例（共 ${filtered.length} 个）`;
  } else {
    noticeBar.classList.add('hidden');
  }

  const box = document.getElementById('accountsContainer');
  if (!state.instances.length) {
    box.innerHTML = `<div class="panel"><p class="empty-hint">暂无已添加的账号。点击右上角「协议登录账号」后台完成验证码登录即自动保存入库。</p></div>`;
    return;
  }
  if (!filtered.length) {
    const emptyDesc = uiState.accountFilter === 'saved'
      ? '当前没有已登录的账号。可点击上方「协议登录账号」完成登录。'
      : '当前没有正在运行的实例。可点击「显示全部」后启动任意账号。';
    box.innerHTML = `<div class="panel"><p class="empty-hint">${esc(emptyDesc)}</p></div>`;
    return;
  }

  box.innerHTML = filtered
    .map((inst) => {
      const authed = isTrulyAuthenticated(inst);
      let statusBadge = `<span class="badge"><span class="status-dot"></span>未登录</span>`;
      if (inst.running) {
        const modeTxt = inst.windowMode === 'embedded'
          ? '内嵌运行中'
          : (inst.desktopVisible ? '独立窗口运行中' : '后台运行中');
        statusBadge =
          inst.authState === 'signed_in'
            ? `<span class="badge green"><span class="status-dot online"></span>${modeTxt} · 已登录</span>`
            : `<span class="badge amber"><span class="status-dot pending"></span>${modeTxt} · 未登录</span>`;
      } else if (authed) {
        statusBadge = `<span class="badge green"><span class="status-dot online"></span>已保存登录态</span>`;
      }

      const defaultTag = inst.isDefault ? `<span class="badge blue">默认账号</span>` : '';
      const ipDisplay = inst.lastExitIp
        ? `${inst.lastExitIp} · ${formatLoc(inst.lastExitLoc)}`
        : (inst.proxy ? '启动时自动校验' : '本地网络直连');
      const localAgentOn = Boolean(inst.localAgentEnabled);

      return `
        <div class="win-card ${inst.running ? 'is-running' : ''}">
          <div class="card-head">
            <div class="card-title">
              <span>${esc(inst.name)}</span>
              ${defaultTag}
            </div>
            ${statusBadge}
          </div>
          <div class="info-list">
            <span class="info-k">登录账号</span>
            <span class="info-v mono">${esc(inst.accountLabel || '未绑定邮箱')}</span>
            <span class="info-k">出口 IP</span>
            <span class="info-v mono">${esc(ipDisplay)}</span>
            <span class="info-k">代理线路</span>
            <span class="info-v mono">${esc(formatBoundProxyCardDisplay(inst))}</span>
            <span class="info-k">本地电脑权限</span>
            <span class="info-v">
              <span class="badge ${localAgentOn ? 'green' : ''}" style="font-size:11px;">
                ${localAgentOn ? '已开启（允许本地文件读写 / 操控电脑）' : '沙箱隔离（仅云端独立环境）'}
              </span>
            </span>
          </div>
          <div class="card-actions">
            ${
              inst.running
                ? `<button type="button" class="btn btn-primary btn-sm" onclick="uiEnterNativeEmbed('${esc(inst.id)}')">内嵌操控</button>
                   <button type="button" class="btn btn-default btn-sm" onclick="uiOpenSingleUploadModal('${esc(inst.id)}')">上传文件</button>
                   <button type="button" class="btn btn-default btn-sm" onclick="uiPreviewWindowModal('${esc(inst.id)}')">画面预览</button>
                   ${
                     inst.desktopVisible
                       ? `<button type="button" class="btn btn-default btn-sm" onclick="uiToggleDesktopWin('${esc(inst.id)}', false)">收回后台</button>`
                       : `<button type="button" class="btn btn-default btn-sm" onclick="uiToggleDesktopWin('${esc(inst.id)}', true)">弹出窗口</button>`
                   }
                   <button type="button" class="btn btn-subtle btn-sm" onclick="uiFocusTopWindow('${esc(inst.id)}')">置顶窗口</button>
                   <button type="button" class="btn btn-danger-outline btn-sm" onclick="uiStopWindow('${esc(inst.id)}')">停止</button>`
                : `<button type="button" class="btn btn-primary btn-sm" onclick="uiLaunchAndEmbed('${esc(inst.id)}')">启动并操控</button>
                   <button type="button" class="btn btn-default btn-sm" onclick="uiLaunchWindow('${esc(inst.id)}', false)">后台启动</button>
                   <button type="button" class="btn btn-default btn-sm" onclick="uiLaunchWindow('${esc(inst.id)}', true)">弹出启动</button>`
            }
            <button type="button" class="btn ${localAgentOn ? 'btn-default' : 'btn-subtle'} btn-sm" onclick="uiToggleLocalAgent('${esc(inst.id)}', ${!localAgentOn})">
              ${localAgentOn ? '关闭本地权限' : '开启本地权限'}
            </button>
            ${
              !inst.isDefault
                ? `<button type="button" class="btn btn-subtle btn-sm" onclick="uiSetDefault('${esc(inst.id)}')">设为默认</button>`
                : ''
            }
            <button type="button" class="btn btn-subtle btn-sm" onclick="uiJumpProtocolForInstance('${esc(inst.id)}')">协议换号/重登</button>
            <span class="spacer"></span>
            <button type="button" class="btn btn-subtle btn-sm" onclick="uiCheckIp('${esc(inst.id)}')">测 IP</button>
            <button type="button" class="btn btn-subtle btn-sm" onclick="uiOpenInstanceFolder('${esc(inst.id)}')">打开目录</button>
            <button type="button" class="btn btn-subtle btn-sm" onclick="uiEditWindow('${esc(inst.id)}')">设置</button>
            <button type="button" class="btn btn-danger-outline btn-sm" onclick="uiDeleteWindow('${esc(inst.id)}')">删除</button>
          </div>
        </div>
      `;
    })
    .join('');
}

// ------------------------- PAGE 4: 1:1 Native Win32 Embedded Muse Desktop Control -------------------------
function ensureChatSelectionValid() {
  if (!state.instances.length) {
    uiState.chatSelectedIds.clear();
    return;
  }
  if (!uiState.chatInitialized || uiState.chatSelectedIds.size === 0) {
    const firstRun = state.instances.find((x) => x.running) || state.instances[0];
    if (firstRun) {
      uiState.chatSelectedIds = new Set([firstRun.id]);
      uiState.chatInitialized = true;
    }
  }
}

document.getElementById('btnSelectAllRunning').addEventListener('click', () => {
  const running = state.instances.filter((x) => x.running).map((x) => x.id);
  const targets = running.length ? running : state.instances.map((x) => x.id);
  if (!targets.length) return notify('暂无可用账号实例', 'err');
  uiState.chatSelectedIds = new Set(targets);
  uiState.chatInitialized = true;
  renderChatPage(true);
});

window.uiClickChatTileSingle = (id) => {
  uiState.chatSelectedIds = new Set([id]);
  renderChatPage(true);
};

window.uiToggleChatTileCheck = (ev, id, checked) => {
  ev.stopPropagation();
  if (checked) {
    uiState.chatSelectedIds.add(id);
  } else {
    uiState.chatSelectedIds.delete(id);
    if (uiState.chatSelectedIds.size === 0 && state.instances.length) {
      uiState.chatSelectedIds.add(id);
    }
  }
  renderChatPage(true);
};

window.uiLaunchAndEmbed = async (id) => {
  notify('正在检查出口 IP 并启动原生 Muse 实例...');
  const res = await window.cockpit.launchInstance(id, true, false);
  if (!res.ok) return notify(res.error, 'err');
  await refreshState(true);
  uiState.chatSelectedIds = new Set([id]);
  uiState.chatInitialized = true;
  switchTab('chat');
};

window.uiLaunchFromChat = async (id) => {
  notify('正在启动原生 Muse 实例并直接内嵌到当前面板...');
  const res = await window.cockpit.launchInstance(id, true, false);
  if (!res.ok) return notify(res.error, 'err');
  await refreshState(true);
  renderChatPage(true);
};

function attachSlotResizeObserver() {
  if (embedResizeObserver) {
    embedResizeObserver.disconnect();
  }
  const seenSizes = new WeakMap();
  embedResizeObserver = new ResizeObserver((entries) => {
    let changed = false;
    for (const ent of entries) {
      const w = Math.round(ent.contentRect.width);
      const h = Math.round(ent.contentRect.height);
      const prev = seenSizes.get(ent.target);
      seenSizes.set(ent.target, { w, h });
      // Ignore ResizeObserver's mandatory initial observation callback so entering the tab NEVER fires a duplicate resize!
      if (prev && (Math.abs(prev.w - w) >= 1 || Math.abs(prev.h - h) >= 1)) {
        changed = true;
      }
    }
    if (changed) {
      scheduleEmbedSync(false);
    }
  });
  document.querySelectorAll('.native-embed-slot').forEach((el) => {
    const r = el.getBoundingClientRect();
    seenSizes.set(el, { w: Math.round(r.width), h: Math.round(r.height) });
    embedResizeObserver.observe(el);
  });
  scheduleEmbedSync(true);
}

function renderChatPage(forceRebuild = false) {
  const tilesBox = document.getElementById('chatTilesStrip');
  const wsBox = document.getElementById('chatWorkspace');

  if (!state.instances.length) {
    tilesBox.innerHTML = '';
    wsBox.innerHTML = `<div class="panel"><p class="empty-hint">暂无账号实例，请先在「账号与多开」或「协议登录」中添加账号。</p></div>`;
    scheduleEmbedSync(true);
    return;
  }

  const selArr = Array.from(uiState.chatSelectedIds);
  const tilesSig = JSON.stringify({
    sel: selArr,
    list: state.instances.map((i) => [i.id, i.name, i.accountLabel, i.running, i.authState, i.lastExitLoc]),
  });
  if (tilesSig !== renderCache.chatTiles) {
    renderCache.chatTiles = tilesSig;
    tilesBox.innerHTML = state.instances
      .map((inst) => {
        const selected = uiState.chatSelectedIds.has(inst.id);
        const locTxt = shortLocBadge(inst.lastExitLoc) || (inst.proxy ? '独立代理' : '直连');
        const authTxt = inst.running
          ? (inst.authState === 'signed_in' ? '已登录' : '未登录')
          : (inst.hasSavedAuth ? '已保存' : '未登录');
        return `
          <div class="mini-tile ${selected ? 'is-selected' : ''}" onclick="uiClickChatTileSingle('${esc(inst.id)}')" title="单击 1:1 满屏内嵌该原生 Muse；勾选复选框可多窗口并排内嵌与群发">
            <div class="mini-tile-top">
              <input
                type="checkbox"
                class="ct-check"
                ${selected ? 'checked' : ''}
                onclick="event.stopPropagation()"
                onchange="uiToggleChatTileCheck(event, '${esc(inst.id)}', this.checked)"
              />
              <span class="status-dot ${inst.running ? 'online' : ''}"></span>
              <span class="mini-tile-name">${esc(inst.name)}</span>
              ${
                !inst.running
                  ? `<button type="button" class="btn btn-primary btn-xs" onclick="event.stopPropagation();uiLaunchFromChat('${esc(inst.id)}')">启动</button>`
                  : `<span class="badge ${inst.authState === 'signed_in' ? 'green' : 'amber'}" style="font-size:10.5px;padding:1px 6px;">${authTxt}</span>`
              }
            </div>
            <div class="mini-tile-sub">
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(inst.accountLabel || '未绑定邮箱')}</span>
              <span class="mono" style="flex-shrink:0;">${esc(locTxt)}</span>
            </div>
          </div>
        `;
      })
      .join('');
  }

  const runSig = selArr.map((id) => {
    const inst = state.instances.find((x) => x.id === id);
    return `${id}:${Boolean(inst?.running)}:${Boolean(inst?.desktopVisible)}:${Boolean(inst?.localAgentEnabled)}`;
  }).join('|');

  if (!forceRebuild && renderCache.chatWorkspaceKey === runSig) {
    scheduleEmbedSync(false);
    return;
  }
  renderCache.chatWorkspaceKey = runSig;

  if (selArr.length === 1) {
    stopBatchPreviewLoop();
    const inst = state.instances.find((x) => x.id === selArr[0]);
    if (!inst) return;
    if (!inst.running) {
      wsBox.innerHTML = `
        <div class="panel" style="flex:1;align-items:center;justify-content:center;gap:14px;text-align:center;">
          <div style="font-size:15px;font-weight:600;">实例「${esc(inst.name)}」尚未启动</div>
          <p class="empty-hint">启动后将直接把原生 Muse 桌面客户端 1:1 满尺寸无边框嵌入此框内，无压缩、无白边、零延迟直接操控。</p>
          <button type="button" class="btn btn-primary" onclick="uiLaunchFromChat('${esc(inst.id)}')">启动并在此处直接内嵌 Muse</button>
        </div>
      `;
      scheduleEmbedSync(true);
      return;
    }

    const ipTag = inst.lastExitIp ? `${inst.lastExitIp} · ${formatLoc(inst.lastExitLoc)}` : '本地直连';
    const localOn = Boolean(inst.localAgentEnabled);
    wsBox.innerHTML = `
      <div class="native-shell-panel">
        <div
          class="native-shell-bar"
          ondragover="event.preventDefault();this.classList.add('is-dragover');"
          ondragleave="this.classList.remove('is-dragover');"
          ondrop="this.classList.remove('is-dragover');uiHandleSingleEmbedDrop(event, '${esc(inst.id)}')"
          title="支持将本地文件或文件夹直接拖拽到此工具栏快速上传至该 Muse"
        >
          <div style="display:flex;align-items:center;gap:8px;min-width:0;">
            <span class="status-dot online"></span>
            <strong style="font-size:12.5px;">${esc(inst.name)}</strong>
            <span class="badge">${esc(ipTag)}</span>
            <span class="empty-hint" style="padding:0;font-size:11.5px;">原生 Muse 桌面端 1:1 零延迟内嵌操控中</span>
          </div>
          <div class="toolbar" style="gap:6px;">
            <button type="button" class="btn btn-primary btn-xs" onclick="uiOpenSingleUploadModal('${esc(inst.id)}')">上传文件/文件夹</button>
            <button
              type="button"
              class="btn ${localOn ? 'btn-default' : 'btn-subtle'} btn-xs"
              onclick="uiToggleLocalAgent('${esc(inst.id)}', ${!localOn})"
              title="控制该 Muse 实例是否拥有读写本地电脑文件、执行本地命令与操控电脑的原生 Agent 权限"
            >${localOn ? '本地权限: 已开启' : '本地权限: 隔离中'}</button>
            <button type="button" class="btn btn-subtle btn-xs" onclick="uiReadConversationModal('${esc(inst.id)}')">同步读取对话</button>
            <button type="button" class="btn btn-subtle btn-xs" onclick="uiDirectNewChat('${esc(inst.id)}')">新建对话</button>
            <button type="button" class="btn btn-subtle btn-xs" onclick="uiRefreshEmbedAlign()">刷新内嵌对位</button>
            <button type="button" class="btn btn-default btn-xs" onclick="uiRetractFromEmbed('${esc(inst.id)}')">收回后台</button>
            <button type="button" class="btn btn-default btn-xs" onclick="uiPopOutFromEmbed('${esc(inst.id)}')">弹出独立窗口</button>
          </div>
        </div>
        <div class="native-embed-slot" data-embed-id="${esc(inst.id)}"></div>
      </div>
    `;
    attachSlotResizeObserver();
  } else {
    // Multi-Select (>=2): Hide native windows to background & render clean 16:9 Landscape Preview + Latest Reply Summary Cards!
    scheduleEmbedSync(true);
    wsBox.innerHTML = `
      <div
        class="batch-bar-wrap"
        ondragover="event.preventDefault();this.classList.add('is-dragover');"
        ondragleave="this.classList.remove('is-dragover');"
        ondrop="this.classList.remove('is-dragover');uiHandleBatchDropFiles(event)"
      >
        <div class="batch-bar-compact">
          <button type="button" class="btn btn-default btn-sm" onclick="uiBatchPickFiles(false)" title="选择本地文件（可多选，也支持直接将文件拖拽到此栏）">上传文件</button>
          <button type="button" class="btn btn-subtle btn-sm" onclick="uiBatchPickFiles(true)" title="选择本地文件夹（自动打包成 .zip 上传）">传文件夹</button>
          <input
            type="text"
            id="batchBroadcastInput"
            placeholder="输入群发消息，或直接拖拽本地文件到此栏批量发送给下方 ${selArr.length} 个 Muse 实例..."
            onkeydown="if(event.key==='Enter'){event.preventDefault();uiBatchBroadcastNow();}"
          />
          <button type="button" class="btn btn-subtle btn-sm" onclick="uiSyncAllBatchConversations(true)">同步读取对话</button>
          <button type="button" class="btn btn-default btn-sm" onclick="uiBatchNewChatAll()">批量新建对话</button>
          <button type="button" id="btnBatchSendNow" class="btn btn-primary btn-sm" onclick="uiBatchBroadcastNow()">批量发送 (${selArr.length})</button>
        </div>
        <div id="batchStagedFilesBar" class="staged-files-bar ${pendingBatchFiles.length ? '' : 'hidden'}"></div>
      </div>

      <div class="batch-cards-grid">
        ${selArr
          .map((id) => {
            const inst = state.instances.find((x) => x.id === id);
            if (!inst) return '';
            const ipBadge = inst.lastExitIp ? `${inst.lastExitIp} · ${shortCountryName(inst.lastExitLoc)}` : '本地直连';
            const cachedImg = batchFrameCache.get(inst.id) || '';
            const cachedConv = batchConvCache.get(inst.id) || null;
            return `
              <div class="batch-landscape-card">
                <div class="batch-card-head">
                  <div style="display:flex;align-items:center;gap:7px;min-width:0;">
                    <span class="status-dot ${inst.running ? 'online' : ''}"></span>
                    <strong style="font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(inst.name)}</strong>
                    <span class="badge">${esc(ipBadge)}</span>
                  </div>
                  <div class="toolbar" style="gap:6px;">
                    ${
                      inst.running
                        ? `<button type="button" class="btn btn-subtle btn-xs" onclick="uiReadConversationModal('${esc(inst.id)}')">完整对话</button>
                           <button type="button" class="btn btn-primary btn-xs" onclick="uiClickChatTileSingle('${esc(inst.id)}')">单独原生操控</button>`
                        : `<button type="button" class="btn btn-primary btn-xs" onclick="uiLaunchFromChat('${esc(inst.id)}')">启动实例</button>`
                    }
                  </div>
                </div>
                ${
                  inst.running
                    ? `<div class="batch-screen-box" onclick="uiClickChatTileSingle('${esc(inst.id)}')" title="点击进入该实例 1:1 满尺寸原生内嵌操控">
                         <img id="batchImg_${esc(inst.id)}" src="${cachedImg}" alt="${esc(inst.name)}" style="${cachedImg ? '' : 'display:none;'}" />
                         <span id="batchPh_${esc(inst.id)}" class="empty-hint" style="${cachedImg ? 'display:none;' : ''}">正在同步 16:9 横版实时画面...</span>
                         <span class="batch-screen-overlay-tip">点击画面进入 1:1 原生操控</span>
                       </div>`
                    : `<div class="batch-screen-box" style="cursor:default;">
                         <span class="empty-hint">实例尚未启动，点击右上角「启动实例」即可在线预览与群发</span>
                       </div>`
                }
                <div class="batch-reply-box" id="batchReply_${esc(inst.id)}">
                  ${renderBatchReplySummaryInner(inst, cachedConv)}
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
    startBatchPreviewLoop();
    renderBatchStagedFilesBar();
    uiSyncAllBatchConversations(false);
  }
}

function renderBatchReplySummaryInner(inst, conv) {
  if (!inst.running) {
    return `<span class="batch-reply-q">实例未运行</span>`;
  }
  if (!conv || !Array.isArray(conv.messages) || !conv.messages.length) {
    return `<span class="batch-reply-q">正在读取最新对话摘要（或当前暂无历史消息）...</span>`;
  }
  const msgs = conv.messages;
  const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
  const lastAsst = [...msgs].reverse().find((m) => m.role === 'assistant');
  const qLine = lastUser ? `<div class="batch-reply-q">最近指令：${esc(lastUser.text.replace(/\s+/g, ' ').slice(0, 90))}</div>` : '';
  const aText = lastAsst ? lastAsst.text.trim().slice(0, 220) : '等待 Muse 回复中...';
  return `${qLine}<div class="batch-reply-a">${esc(aText)}</div>`;
}

function stopBatchPreviewLoop() {
  if (batchPreviewTimer) {
    clearInterval(batchPreviewTimer);
    batchPreviewTimer = null;
  }
}

async function pollBatchLiveFramesOnce() {
  if (batchPreviewBusy || uiState.activeTab !== 'chat' || uiState.chatSelectedIds.size < 2 || isOverlayModalOpen()) {
    return;
  }
  batchPreviewBusy = true;
  try {
    const ids = Array.from(uiState.chatSelectedIds).filter((id) =>
      state.instances.some((x) => x.id === id && x.running)
    );
    await Promise.all(
      ids.map(async (id) => {
        const res = await window.cockpit.liveFrameInstance(id, 72);
        if (res.ok && res.data?.ok && res.data.dataUrl) {
          batchFrameCache.set(id, res.data.dataUrl);
          const imgEl = document.getElementById(`batchImg_${id}`);
          const phEl = document.getElementById(`batchPh_${id}`);
          if (imgEl) {
            imgEl.src = res.data.dataUrl;
            imgEl.style.display = 'block';
          }
          if (phEl) phEl.style.display = 'none';
        }
      })
    );
  } finally {
    batchPreviewBusy = false;
  }
}

function startBatchPreviewLoop() {
  stopBatchPreviewLoop();
  pollBatchLiveFramesOnce();
  batchPreviewTimer = setInterval(pollBatchLiveFramesOnce, 1600);
}

window.uiSyncAllBatchConversations = async (showToast = false) => {
  const ids = Array.from(uiState.chatSelectedIds).filter((id) =>
    state.instances.some((x) => x.id === id && x.running)
  );
  await Promise.all(
    ids.map(async (id) => {
      const res = await window.cockpit.readChat(id, 8);
      if (res.ok && res.data) {
        batchConvCache.set(id, res.data);
        const box = document.getElementById(`batchReply_${id}`);
        const inst = state.instances.find((x) => x.id === id);
        if (box && inst) {
          box.innerHTML = renderBatchReplySummaryInner(inst, res.data);
        }
      }
    })
  );
  if (showToast) notify('已同步读取所有勾选实例的最新对话内容');
};

window.uiRefreshEmbedAlign = async () => {
  lastEmbedSig = '';
  await scheduleEmbedSync(true);
  notify('已重新校准原生窗口无边框对位');
};

window.uiRetractFromEmbed = async (id) => {
  await window.cockpit.setWindowVisible(id, false);
  notify('实例已收回后台静默运行');
  switchTab('accounts');
  refreshState(false);
};

window.uiReadConversationModal = async (id) => {
  const inst = state.instances.find((x) => x.id === id);
  const res = await window.cockpit.readChat(id, 20);
  if (!res.ok) return notify(res.error, 'err');
  const msgs = res.data.messages || [];
  const textBody = msgs.length
    ? msgs.map((m) => `【${m.role === 'user' ? '提问' : 'Muse'}】\n${m.text}`).join('\n\n────────────────────\n\n')
    : (res.data.rawTail || '当前暂无对话内容');
  window.__lastReadConvText = textBody;
  openModal(
    `同步对话记录 — ${inst ? inst.name : id}`,
    `
    <pre class="code-block" style="max-height:56vh;overflow-y:auto;">${esc(textBody)}</pre>
    <div class="modal-footer" style="justify-content:flex-end;">
      <button type="button" class="btn btn-default" onclick="window.cockpit.copyText(window.__lastReadConvText||'');notify('对话内容已复制');">复制全部文本</button>
      <button type="button" class="btn btn-primary" onclick="closeModal()">关闭</button>
    </div>
    `,
    680
  );
};

window.uiPreviewWindowModal = async (id) => {
  const inst = state.instances.find((x) => x.id === id);
  if (!inst || !inst.running) return notify('实例尚未运行', 'err');
  openModal(
    `实时画面预览 — ${inst.name}`,
    `
    <div class="batch-screen-box" style="border-radius:6px;border:1px solid var(--border);cursor:default;">
      <img id="modalPreviewImg" alt="预览加载中" style="display:none;" />
      <span id="modalPreviewHint" class="empty-hint">正在获取 16:9 完整窗口画面...</span>
    </div>
    <div class="modal-footer">
      <button type="button" class="btn btn-default" onclick="uiRefreshPreviewModal('${esc(id)}')">刷新画面</button>
      <div class="modal-footer-right">
        <button type="button" class="btn btn-subtle" onclick="closeModal()">关闭</button>
        <button type="button" class="btn btn-primary" onclick="closeModal();uiEnterNativeEmbed('${esc(id)}')">转入 1:1 内嵌操控</button>
      </div>
    </div>
    `,
    760
  );
  await window.uiRefreshPreviewModal(id);
};

window.uiRefreshPreviewModal = async (id) => {
  const hint = document.getElementById('modalPreviewHint');
  const img = document.getElementById('modalPreviewImg');
  if (hint) { hint.style.display = 'block'; hint.textContent = '正在刷新实时画面...'; }
  const res = await window.cockpit.liveFrameInstance(id, 84);
  if (!res.ok || !res.data?.ok) {
    if (hint) hint.textContent = `获取画面失败: ${res.error || res.data?.error || '未知错误'}`;
    return;
  }
  if (img) {
    img.src = res.data.dataUrl;
    img.style.display = 'block';
  }
  if (hint) hint.style.display = 'none';
};

window.uiPopOutFromEmbed = async (id) => {
  // Switch back to Accounts page or pop out so embed loop doesn't immediately re-dock it
  await window.cockpit.setWindowVisible(id, true);
  notify('已弹出为独立桌面窗口');
  switchTab('accounts');
  refreshState(false);
};

window.uiDirectNewChat = async (id) => {
  const res = await window.cockpit.newChat(id);
  if (!res.ok) return notify(res.error, 'err');
  notify('已开启新对话');
};

const pendingBatchFiles = [];
let pendingModalFiles = [];

function formatFileSizeShort(bytes) {
  const b = Number(bytes) || 0;
  if (b <= 0) return '';
  if (b < 1024) return `${b} B`;
  if (b < 1048576) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / 1048576).toFixed(1)} MB`;
}

function addUniqueFilesToList(targetArr, incoming) {
  for (const f of incoming || []) {
    if (!f || !f.path) continue;
    if (!targetArr.some((x) => x.path === f.path)) {
      targetArr.push(f);
    }
  }
}

function renderBatchStagedFilesBar() {
  const bar = document.getElementById('batchStagedFilesBar');
  if (!bar) return;
  if (!pendingBatchFiles.length) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }
  bar.classList.remove('hidden');
  bar.innerHTML =
    `<span class="staged-label">待群发附件 (${pendingBatchFiles.length})：</span>` +
    pendingBatchFiles
      .map((f, idx) => {
        const sz = formatFileSizeShort(f.size);
        return `<span class="staged-chip" title="${esc(f.path)}">
          <span>${esc(f.name)}${sz ? ` (${sz})` : ''}</span>
          <button type="button" class="staged-rm" onclick="uiRemoveBatchFile(${idx})">×</button>
        </span>`;
      })
      .join('') +
    `<button type="button" class="btn btn-subtle btn-xs" onclick="uiClearBatchFiles()">清空附件</button>`;
}

window.uiRemoveBatchFile = (idx) => {
  pendingBatchFiles.splice(idx, 1);
  renderBatchStagedFilesBar();
};

window.uiClearBatchFiles = () => {
  pendingBatchFiles.length = 0;
  renderBatchStagedFilesBar();
};

window.uiBatchPickFiles = async (pickDir = false) => {
  const res = pickDir ? await window.cockpit.pickUploadFolder() : await window.cockpit.pickUploadFiles();
  if (!res.ok) return notify(res.error, 'err');
  if (res.data?.canceled || !res.data?.files?.length) return;
  addUniqueFilesToList(pendingBatchFiles, res.data.files);
  renderBatchStagedFilesBar();
};

window.uiHandleBatchDropFiles = (ev) => {
  ev.preventDefault();
  const dropped = window.cockpit.resolveDroppedFiles(ev.dataTransfer?.files || []);
  if (!dropped.length) return;
  addUniqueFilesToList(pendingBatchFiles, dropped);
  renderBatchStagedFilesBar();
  notify(`已添加 ${dropped.length} 个待群发本地文件`);
};

window.uiToggleLocalAgent = async (id, enabled) => {
  const inst = state.instances.find((x) => x.id === id);
  const res = await window.cockpit.setLocalAgent(id, Boolean(enabled));
  if (!res.ok) return notify(res.error, 'err');
  notify(
    enabled
      ? `已开启「${inst ? inst.name : id}」的本地电脑操控与本地文件读写 Agent 权限`
      : `已关闭「${inst ? inst.name : id}」的本地电脑权限（恢复纯云端沙箱隔离）`
  );
  await refreshState(false);
  if (uiState.activeTab === 'chat') renderChatPage(true);
};

function renderSingleModalFilesList() {
  const box = document.getElementById('singleModalFilesList');
  if (!box) return;
  if (!pendingModalFiles.length) {
    box.innerHTML = `<div class="empty-hint" style="padding:10px;">暂未选择文件，点击上方按钮选择本地文件/文件夹，或直接将文件拖拽到此区域</div>`;
    return;
  }
  box.innerHTML = pendingModalFiles
    .map((f, idx) => {
      const sz = formatFileSizeShort(f.size);
      return `<div class="staged-row">
        <span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(f.name)}${sz ? ` (${sz})` : ''}</span>
        <button type="button" class="btn btn-subtle btn-xs" onclick="uiRemoveModalFile(${idx})">移除</button>
      </div>`;
    })
    .join('');
}

window.uiRemoveModalFile = (idx) => {
  pendingModalFiles.splice(idx, 1);
  renderSingleModalFilesList();
};

window.uiModalPickFiles = async (pickDir = false) => {
  const res = pickDir ? await window.cockpit.pickUploadFolder() : await window.cockpit.pickUploadFiles();
  if (!res.ok) return notify(res.error, 'err');
  if (res.data?.canceled || !res.data?.files?.length) return;
  addUniqueFilesToList(pendingModalFiles, res.data.files);
  renderSingleModalFilesList();
};

window.uiHandleModalDropFiles = (ev) => {
  ev.preventDefault();
  const dropped = window.cockpit.resolveDroppedFiles(ev.dataTransfer?.files || []);
  if (!dropped.length) return;
  addUniqueFilesToList(pendingModalFiles, dropped);
  renderSingleModalFilesList();
};

window.uiHandleSingleEmbedDrop = (ev, id) => {
  ev.preventDefault();
  const dropped = window.cockpit.resolveDroppedFiles(ev.dataTransfer?.files || []);
  if (!dropped.length) return;
  window.uiOpenSingleUploadModal(id, dropped);
};

window.uiOpenSingleUploadModal = (id, preselectedFiles = []) => {
  const inst = state.instances.find((x) => x.id === id);
  if (!inst || !inst.running) return notify('请先启动该 Muse 实例后再上传文件', 'err');
  pendingModalFiles = Array.isArray(preselectedFiles) ? [...preselectedFiles] : [];
  openModal(
    `上传本地文件 / 文件夹 — ${inst.name}`,
    `
    <div style="display:flex;gap:8px;margin-bottom:10px;">
      <button type="button" class="btn btn-default btn-sm" onclick="uiModalPickFiles(false)">选择本地文件（可多选）</button>
      <button type="button" class="btn btn-subtle btn-sm" onclick="uiModalPickFiles(true)">选择整个文件夹（自动打包 .zip）</button>
    </div>
    <div
      id="singleModalFilesList"
      class="upload-drop-zone"
      ondragover="event.preventDefault();this.classList.add('is-dragover');"
      ondragleave="this.classList.remove('is-dragover');"
      ondrop="this.classList.remove('is-dragover');uiHandleModalDropFiles(event)"
    ></div>
    <div class="form-row" style="margin-top:10px;">
      <label class="form-label">随文件附带的指令说明（选填）</label>
      <input type="text" id="singleUploadMessage" placeholder="例如：请把这几个文件上传到当前打开的 GitHub 仓库对应目录..." />
    </div>
    <label class="target-chip" style="width:fit-content;margin-top:6px;">
      <input type="checkbox" id="singleUploadAutoSend" checked />
      <span>上传后立即自动点击发送（取消勾选则仅挂载到聊天输入框供你手动确认）</span>
    </label>
    <div class="modal-footer">
      <span class="empty-hint" style="padding:0;font-size:11.5px;">上传后的文件在 Muse 对话与内置浏览器中均可直接使用</span>
      <div class="modal-footer-right">
        <button type="button" class="btn btn-subtle" onclick="closeModal()">取消</button>
        <button type="button" id="btnConfirmSingleUpload" class="btn btn-primary" onclick="uiSubmitSingleUpload('${esc(id)}')">立即上传</button>
      </div>
    </div>
    `,
    560
  );
  renderSingleModalFilesList();
};

window.uiSubmitSingleUpload = async (id) => {
  if (!pendingModalFiles.length) return notify('请先选择或拖入要上传的本地文件', 'err');
  const msgEl = document.getElementById('singleUploadMessage');
  const autoEl = document.getElementById('singleUploadAutoSend');
  const btn = document.getElementById('btnConfirmSingleUpload');
  const message = msgEl ? msgEl.value.trim() : '';
  const autoSend = autoEl ? Boolean(autoEl.checked) : true;
  const filePaths = pendingModalFiles.map((f) => f.path);

  if (btn) {
    btn.disabled = true;
    btn.textContent = '正在注入并上传...';
  }
  const res = await window.cockpit.uploadChatFiles({
    instanceId: id,
    filePaths,
    message,
    autoSend,
    waitForReply: false,
    timeoutSec: 120,
  });
  if (btn) {
    btn.disabled = false;
    btn.textContent = '立即上传';
  }
  if (!res.ok) return notify(res.error, 'err');
  pendingModalFiles = [];
  closeModal();
  notify(
    autoSend
      ? `已将 ${filePaths.length} 个本地文件发送至 Muse`
      : `已将 ${filePaths.length} 个本地文件挂载到 Muse 输入框`
  );
};

window.uiBatchBroadcastNow = async () => {
  const input = document.getElementById('batchBroadcastInput');
  const btn = document.getElementById('btnBatchSendNow');
  if (!input) return;
  const message = input.value.trim();
  const hasFiles = pendingBatchFiles.length > 0;
  if (!message && !hasFiles) return notify('请输入要批量发送的消息，或选择要群发的本地文件', 'err');

  const ids = Array.from(uiState.chatSelectedIds).filter((id) =>
    state.instances.find((x) => x.id === id && x.running)
  );
  if (!ids.length) return notify('所选实例尚未启动', 'err');

  input.value = '';
  if (btn) btn.disabled = true;

  let res;
  if (hasFiles) {
    const filePaths = pendingBatchFiles.map((f) => f.path);
    res = await window.cockpit.uploadChatFiles({
      instanceIds: ids,
      filePaths,
      message,
      autoSend: true,
      waitForReply: false,
      timeoutSec: 120,
    });
    if (res.ok) {
      pendingBatchFiles.length = 0;
      renderBatchStagedFilesBar();
    }
  } else {
    res = await window.cockpit.broadcastChat({
      message,
      instanceIds: ids,
      waitForReply: false,
      timeoutSec: 30,
    });
  }

  if (btn) btn.disabled = false;
  if (!res.ok) return notify(res.error, 'err');
  notify(
    hasFiles
      ? `已向 ${ids.length} 个 Muse 实例并发上传本地文件并下发指令...`
      : `已同步下发至 ${ids.length} 个 Muse 实例，正在自动更新各卡片回复摘要...`
  );
  setTimeout(() => uiSyncAllBatchConversations(false), 1800);
  setTimeout(() => uiSyncAllBatchConversations(false), 5000);
  setTimeout(() => uiSyncAllBatchConversations(false), 9500);
};

window.uiBatchNewChatAll = async () => {
  const ids = Array.from(uiState.chatSelectedIds).filter((id) =>
    state.instances.find((x) => x.id === id && x.running)
  );
  await Promise.all(ids.map((id) => window.cockpit.newChat(id)));
  notify('已在所选实例开启新对话');
};

// ------------------------- PAGE 2: Protocol Login (Password-First + Single Proxy Dropdown) -------------------------
function renderProtocolSideInfo() {
  const pxSig = JSON.stringify(state.proxies.map((p) => [p.id, p.name, p.url, p.lastIp, p.lastLoc, p.host]));
  if (pxSig !== renderCache.protoProxies) {
    renderCache.protoProxies = pxSig;
    const sel = document.getElementById('pProxySelect');
    const prevVal = sel.value || '';
    sel.innerHTML = buildSingleProxySelectOptionsHtml(prevVal);
  }

  const miniSig = JSON.stringify(
    state.instances.map((i) => [i.id, i.name, i.accountLabel, i.hasSavedAuth, i.running, i.authState])
  );
  if (miniSig !== renderCache.protoMini) {
    renderCache.protoMini = miniSig;
    const box = document.getElementById('protoSavedMiniList');
    if (!state.instances.length) {
      box.innerHTML = `<div class="empty-hint">还没有已保存的账号，在左侧完成协议登录后将实时同步显示在这里。</div>`;
    } else {
      box.innerHTML = state.instances
        .map((i) => {
          const ok = isTrulyAuthenticated(i);
          return `
            <div class="log-item" style="justify-content: space-between;">
              <span><strong>${esc(i.name)}</strong> · ${esc(i.accountLabel || '未绑定邮箱')}</span>
              <span class="badge ${ok ? 'green' : 'amber'}">${i.running ? (ok ? '运行中·已登录' : '运行中·未登录') : (ok ? '已保存登录态' : '未登录')}</span>
            </div>
          `;
        })
        .join('');
    }
  }
}

document.getElementById('btnProtoManageProxies').addEventListener('click', () => {
  switchTab('proxies');
});

document.getElementById('btnProtoSendOtp').addEventListener('click', async () => {
  const email = document.getElementById('pEmail').value.trim();
  const proxy = document.getElementById('pProxySelect').value.trim();
  if (!email) return notify('请先填写登录邮箱', 'err');

  const btn = document.getElementById('btnProtoSendOtp');
  const msg = document.getElementById('protoStatusMsg');
  const badge = document.getElementById('protoStepBadge');
  btn.disabled = true;
  msg.textContent = '正在通过后台纯协议请求发送邮箱验证码...';
  badge.textContent = '请求验证码中...';
  badge.className = 'badge amber';

  const res = await window.cockpit.protocolSendOtp({ email, proxy });
  btn.disabled = false;
  if (!res.ok) {
    badge.textContent = '发送失败';
    msg.textContent = `发送失败: ${res.error}`;
    return notify(res.error, 'err');
  }

  currentProtoFlowId = res.data.flowId;
  badge.textContent = '验证码已发送';
  badge.className = 'badge green';
  msg.textContent = `6 位验证码已发往 ${email}，请填入验证码输入框后点击「协议登录并自动保存」。`;
  document.getElementById('pOtpCode').focus();
  notify('验证码已发送至邮箱');
});

document.getElementById('btnProtoConfirm').addEventListener('click', async () => {
  const email = document.getElementById('pEmail').value.trim();
  const password = document.getElementById('pPassword').value;
  const otpCode = document.getElementById('pOtpCode').value.trim();
  const proxy = document.getElementById('pProxySelect').value.trim();
  const name = document.getElementById('pAccountName').value.trim();
  const instanceId = document.getElementById('pTargetInstanceId').value.trim();
  const autoLaunch = document.getElementById('pAutoLaunch').checked;
  const msg = document.getElementById('protoStatusMsg');
  const badge = document.getElementById('protoStepBadge');

  if (!email) return notify('请先填写登录邮箱', 'err');
  if (otpCode && !currentProtoFlowId) {
    return notify('请先点击「获取验证码」或直接清空验证码用密码登录', 'err');
  }

  const btn = document.getElementById('btnProtoConfirm');
  btn.disabled = true;
  badge.textContent = otpCode ? '校验验证码中...' : (password ? '优先密码直登中...' : '发送验证码中...');
  badge.className = 'badge amber';
  msg.textContent = otpCode
    ? '正在独立沙箱中核验验证码并生成本地加密认证凭证...'
    : (password ? '正在优先尝试密码协议直登（若触发二次验证将自动切换为邮箱验证码）...' : '正在向该邮箱发送 6 位登录验证码...');

  const res = await window.cockpit.protocolLogin({
    email,
    password,
    otpCode,
    flowId: currentProtoFlowId,
    proxy,
    name,
    instanceId,
    autoLaunch,
  });
  btn.disabled = false;
  if (!res.ok) {
    badge.textContent = '登录未通过';
    msg.textContent = `登录未通过: ${res.error}`;
    return notify(res.error, 'err');
  }

  if (res.data.status === 'otp_required') {
    currentProtoFlowId = res.data.flowId;
    badge.textContent = '需邮箱验证码';
    badge.className = 'badge amber';
    msg.textContent = `${res.data.fallbackReason}（目标邮箱：${email}）。请填入 6 位验证码后再次点击下方按钮完成登录。`;
    document.getElementById('pOtpCode').focus();
    return notify('请输入发往邮箱的 6 位验证码完成验证');
  }

  currentProtoFlowId = '';
  document.getElementById('pPassword').value = '';
  document.getElementById('pOtpCode').value = '';
  document.getElementById('pTargetInstanceId').value = '';
  badge.textContent = '已登录并自动入库';
  badge.className = 'badge green';
  const methodDesc = res.data.loginMethod === 'password_direct' ? '密码直接验证通过（免验证码）' : '邮箱验证码核验通过';
  msg.textContent = `账号 ${res.data.email} 已通过${methodDesc}生成桌面端凭证并安全落盘${res.data.launched ? '，实例已在后台启动就绪' : ''}。`;
  notify(`账号「${res.data.name}」${methodDesc}并已自动保存`);
  refreshState(true);
});

// ------------------------- PAGE 3: Universal Auto-Detect Proxy Network -------------------------
function renderProxiesSection() {
  const sig = JSON.stringify(state.proxies);
  if (sig === renderCache.proxies) return;
  renderCache.proxies = sig;

  const box = document.getElementById('proxiesContainer');
  if (!state.proxies.length) {
    box.innerHTML = `<div style="padding: 16px;" class="empty-hint">暂无代理线路。点击右上角「单独添加」或「批量导入」，无需选择协议，系统将全自动识别 HTTP / SOCKS5 / SS / VLESS / VMess / Trojan / Hy2 等全部格式。</div>`;
    return;
  }

  box.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>别名</th>
          <th>自动识别类型</th>
          <th>服务器 : 端口</th>
          <th>认证 / 加密</th>
          <th>实测出口 IP / 地区</th>
          <th>响应耗时</th>
          <th style="text-align:right;">操作</th>
        </tr>
      </thead>
      <tbody>
        ${state.proxies
          .map((p) => {
            const proto = String(p.protocol || 'http').toUpperCase();
            const endpoint = p.displayEndpoint || (p.host && p.port ? `${p.host}:${p.port}` : maskProxyUrl(p.url));
            const isShare = Boolean(p.isShareUri || ['SS', 'VLESS', 'VMESS', 'TROJAN', 'HY2', 'TUIC'].includes(proto));
            const authBadge = isShare
              ? `<span class="badge blue">加密节点</span>`
              : p.hasAuth
                ? `<span class="badge blue">账密 (${esc(p.username)})</span>`
                : `<span class="badge">免密</span>`;
            const ipBadge = p.lastIp
              ? `<span class="badge green">${esc(p.lastIp)} · ${esc(formatLoc(p.lastLoc))}</span>`
              : p.healthy === false
                ? `<span class="badge amber">连接未通</span>`
                : `<span class="badge">待测试</span>`;
            return `
          <tr>
            <td><strong>${esc(p.name)}</strong></td>
            <td><span class="badge">${esc(proto)}</span></td>
            <td class="mono">${esc(endpoint)}</td>
            <td>${authBadge}</td>
            <td>${ipBadge}</td>
            <td class="mono">${p.latencyMs ? `${p.latencyMs} ms` : '-'}</td>
            <td style="text-align:right;">
              <button type="button" class="btn btn-default btn-xs" onclick="uiTestProxy('${esc(p.id)}')">测速验 IP</button>
              <button type="button" class="btn btn-subtle btn-xs" onclick="uiEditProxy('${esc(p.id)}')">编辑</button>
              <button type="button" class="btn btn-danger-outline btn-xs" onclick="uiDeleteProxy('${esc(p.id)}')">删除</button>
            </td>
          </tr>
        `;
          })
          .join('')}
      </tbody>
    </table>
  `;
}

function openProxyDialog(mode = 'single', editItem = null) {
  const isEdit = Boolean(editItem);
  const title = isEdit ? `编辑代理线路 — ${editItem.name}` : (mode === 'batch' ? '批量导入代理 (自动识别格式)' : '添加代理线路 (自动识别协议)');
  const modeHeader = isEdit
    ? ''
    : `
      <div class="mode-tabs">
        <button type="button" class="mode-tab ${mode === 'single' ? 'active' : ''}" onclick="uiSwitchProxyModalMode('single')">单独添加</button>
        <button type="button" class="mode-tab ${mode === 'batch' ? 'active' : ''}" onclick="uiSwitchProxyModalMode('batch')">批量导入</button>
      </div>
    `;

  const isShareEdit = Boolean(
    editItem && (editItem.isShareUri || ['ss', 'vless', 'vmess', 'trojan', 'hy2', 'tuic'].includes(String(editItem.protocol || '').toLowerCase()))
  );
  const initialHostVal = editItem ? (isShareEdit ? editItem.url : editItem.host) : '';

  const bodyHtml =
    mode === 'batch' && !isEdit
      ? `
      ${modeHeader}
      <div class="form-row" style="margin-bottom:6px;">
        <label class="form-label">粘贴代理或节点列表（无需选择协议，支持多格式混贴与 Base64 订阅）</label>
        <textarea
          id="fBatchLines"
          class="mono"
          rows="9"
          placeholder="194.50.145.229:12323:14aceb90dee24:1728834e2f&#10;127.0.0.1:30801&#10;vless://uuid@server:443?security=reality&amp;sni=...#日本节点&#10;ss://... 或 vmess://... 或 trojan://... 或 hy2://..."
        ></textarea>
      </div>
      <div class="empty-hint" style="padding:2px 0 0;line-height:1.5;">
        全自动识别：IP:端口:账号:密码、IP:端口、HTTP / HTTPS / SOCKS5 / SOCKS4、VLESS、VMess、SS、Trojan、Hysteria2、TUIC
      </div>
      <div class="modal-footer" style="justify-content:flex-end;">
        <button type="button" class="btn btn-subtle" onclick="closeModal()">取消</button>
        <button type="button" class="btn btn-primary" onclick="submitBatchProxies()">确定导入</button>
      </div>
    `
      : `
      ${modeHeader}
      <div class="v2-form">
        <div class="v2-row">
          <label class="v2-label">别名 (可选)</label>
          <input type="text" id="fPxName" value="${esc(editItem ? editItem.name : '')}" placeholder="留空则自动使用节点名或 IP:端口" />
        </div>
        <div class="v2-row">
          <label class="v2-label">地址或节点链接</label>
          <input
            type="text"
            id="fPxHost"
            class="mono"
            value="${esc(initialHostVal)}"
            oninput="uiOnProxyHostInput(this.value)"
            placeholder="填 IP / 域名，或直接粘贴整条 vless/ss/vmess/ip:端口:账号:密码"
          />
        </div>
        <div id="fPxExtraFields" class="v2-form ${isShareEdit ? 'hidden' : ''}">
          <div class="v2-row">
            <label class="v2-label">端口</label>
            <input type="text" id="fPxPort" class="mono" value="${esc(editItem && !isShareEdit && editItem.port ? editItem.port : '')}" placeholder="例如：30801 或 12323" />
          </div>
          <div class="v2-row">
            <label class="v2-label">用户名 (可选)</label>
            <input type="text" id="fPxUser" class="mono" value="${esc(editItem && !isShareEdit ? editItem.username : '')}" placeholder="免密可留空" />
          </div>
          <div class="v2-row">
            <label class="v2-label">密码 (可选)</label>
            <input type="text" id="fPxPass" class="mono" value="${esc(editItem && !isShareEdit ? editItem.password : '')}" placeholder="免密可留空" />
          </div>
        </div>
      </div>
      <div id="fPxAutoTip" class="empty-hint" style="padding:8px 0 0;font-size:11.5px;">
        ${isShareEdit ? '已识别为整条加密节点链接，无需填写端口与协议，可直接测试连接或保存。' : '无需手动选择协议，系统将自动握手识别真实协议类型。'}
      </div>
      <div id="fPxTestBar" class="test-result-bar hidden"></div>
      <div class="modal-footer">
        <button type="button" id="btnRawTestProxy" class="btn btn-default" onclick="uiTestRawProxyForm()">测试连接</button>
        <div class="modal-footer-right">
          <button type="button" class="btn btn-subtle" onclick="closeModal()">取消</button>
          <button type="button" class="btn btn-primary" onclick="submitSingleProxy('${esc(isEdit ? editItem.id : '')}')">确定</button>
        </div>
      </div>
    `;

  openModal(title, bodyHtml, 520);
}

window.uiOnProxyHostInput = (val) => {
  const s = String(val || '').trim();
  const extra = document.getElementById('fPxExtraFields');
  const tip = document.getElementById('fPxAutoTip');
  if (!extra) return;

  if (/^(ss|vless|vmess|trojan|hy2|hysteria2|tuic):\/\//i.test(s)) {
    extra.classList.add('hidden');
    if (tip) tip.textContent = '已自动识别为加密节点分享链接，可直接点击「测试连接」或「确定」。';
    return;
  }

  extra.classList.remove('hidden');
  if (!s.includes('://') && !s.includes('@') && s.includes(':')) {
    const parts = s.split(':');
    if ((parts.length === 2 || parts.length >= 4) && /^\d{1,5}$/.test(parts[1].trim())) {
      document.getElementById('fPxHost').value = parts[0].trim();
      document.getElementById('fPxPort').value = parts[1].trim();
      if (parts.length >= 4) {
        document.getElementById('fPxUser').value = parts[2].trim();
        document.getElementById('fPxPass').value = parts.slice(3).join(':').trim();
      }
      if (tip) tip.textContent = '已自动拆分填充地址、端口与账号密码，系统将自动识别真实协议类型。';
      return;
    }
  }
  if (tip) tip.textContent = '无需手动选择协议，支持 HTTP / HTTPS / SOCKS5 / SOCKS4 / SS / VLESS / VMess / Trojan / Hy2 全自动识别。';
};

window.uiSwitchProxyModalMode = (mode) => openProxyDialog(mode, null);
document.getElementById('btnAddProxy').addEventListener('click', () => openProxyDialog('single', null));
document.getElementById('btnBatchImportProxy').addEventListener('click', () => openProxyDialog('batch', null));

window.uiEditProxy = (id) => {
  const item = state.proxies.find((p) => p.id === id);
  if (!item) return;
  openProxyDialog('single', item);
};

function readSingleProxyFormPayload() {
  const hostOrLink = document.getElementById('fPxHost').value.trim();
  const isFullUri = /^[a-zA-Z0-9+.-]+:\/\//.test(hostOrLink);
  if (isFullUri) {
    return {
      name: document.getElementById('fPxName').value.trim(),
      raw: hostOrLink,
      host: hostOrLink,
    };
  }
  return {
    protocol: 'auto',
    name: document.getElementById('fPxName').value.trim(),
    host: hostOrLink,
    port: Number(document.getElementById('fPxPort').value.trim()),
    username: document.getElementById('fPxUser').value.trim(),
    password: document.getElementById('fPxPass').value.trim(),
  };
}

window.uiTestRawProxyForm = async () => {
  const bar = document.getElementById('fPxTestBar');
  const btn = document.getElementById('btnRawTestProxy');
  const payload = readSingleProxyFormPayload();
  if (!payload.host) {
    bar.className = 'test-result-bar err';
    bar.textContent = '请先填写代理地址或粘贴节点链接';
    return;
  }
  if (!payload.raw && !payload.port && !payload.host.includes(':')) {
    bar.className = 'test-result-bar err';
    bar.textContent = '请填写代理端口号';
    return;
  }
  btn.disabled = true;
  bar.className = 'test-result-bar';
  bar.textContent = '正在自动识别协议并检测真实出口 IP...';
  const res = await window.cockpit.testProxyRaw(payload);
  btn.disabled = false;
  if (!res.ok || !res.data?.ok) {
    bar.className = 'test-result-bar err';
    bar.textContent = `连接未通：${res.error || res.data?.error || '未知错误'}`;
    return;
  }
  const protoTag = res.data.detectedProtocol ? `[自动识别: ${res.data.detectedProtocol}] ` : '';
  bar.className = 'test-result-bar ok';
  bar.textContent = `${protoTag}连接成功 · 出口 IP: ${res.data.ip} · ${formatLoc(res.data.loc)} (${res.data.latencyMs} ms)`;
};

window.submitSingleProxy = async (editId = '') => {
  const payload = readSingleProxyFormPayload();
  if (!payload.host) return notify('请填写代理地址或粘贴节点链接', 'err');
  if (!payload.raw && (!payload.port || payload.port < 1 || payload.port > 65535) && !payload.host.includes(':')) {
    return notify('请填写有效的端口号 (1-65535)', 'err');
  }

  const res = editId
    ? await window.cockpit.updateProxy(editId, payload)
    : await window.cockpit.addProxy(payload);
  if (!res.ok) return notify(res.error, 'err');
  closeModal();
  const proto = String(res.data.protocol || '').toUpperCase();
  notify(editId ? `代理线路已更新（自动识别为 ${proto}）` : `代理已添加（自动识别为 ${proto}）`);
  refreshState(false);
};

window.submitBatchProxies = async () => {
  const rawText = document.getElementById('fBatchLines').value;
  const res = await window.cockpit.importProxiesBatch(rawText);
  if (!res.ok) return notify(res.error, 'err');
  const { addedCount, errors } = res.data;
  if (!addedCount && errors && errors.length) {
    return notify(errors[0], 'err');
  }
  closeModal();
  if (errors && errors.length) {
    notify(`成功自动识别并导入 ${addedCount} 条，${errors.length} 条格式有误已跳过`, 'err');
  } else {
    notify(`已自动识别并批量导入 ${addedCount} 条代理线路`);
  }
  refreshState(false);
};

window.uiTestProxy = async (id) => {
  notify('正在测速并检查出口 IP...');
  const res = await window.cockpit.testProxy(id);
  if (!res.ok || !res.data.healthy) return notify(`连接失败: ${res.error || res.data?.check?.error}`, 'err');
  notify(`连接正常: ${res.data.lastIp} · ${formatLoc(res.data.lastLoc)} (${res.data.latencyMs} ms)`);
  refreshState(false);
};

window.uiDeleteProxy = async (id) => {
  const item = state.proxies.find((p) => p.id === id);
  const ok = await askConfirm({
    title: '删除代理线路',
    message: `确定要删除代理线路「${item ? item.name : id}」吗？`,
    okText: '确认删除',
    danger: true,
  });
  if (!ok) return;
  await window.cockpit.deleteProxy(id);
  notify('代理线路已删除');
  refreshState(false);
};

document.getElementById('btnTestAllProxies').addEventListener('click', async () => {
  notify('正在检测所有代理线路...');
  await window.cockpit.testAllProxies();
  notify('检测完成');
  refreshState(false);
});

// ------------------------- Account & Window Actions -------------------------
window.uiLaunchWindow = async (id, showDesktopWindow = false) => {
  notify(showDesktopWindow ? '正在检查出口并弹出独立窗口...' : '正在检查出口并在后台启动实例...');
  const res = await window.cockpit.launchInstance(id, true, showDesktopWindow);
  if (!res.ok) return notify(res.error, 'err');
  notify(
    `${showDesktopWindow ? '已打开独立窗口' : '已在后台启动'}「${res.data.name}」${res.data.exitIp ? ` · 出口 ${res.data.exitIp}` : ''}`
  );
  refreshState(true);
};

window.uiToggleDesktopWin = async (id, visible) => {
  const res = await window.cockpit.setWindowVisible(id, visible);
  if (!res.ok) return notify(res.error, 'err');
  notify(visible ? '已弹出为独立桌面窗口' : '已收回后台静默运行');
  refreshState(false);
};

window.uiFocusTopWindow = async (id) => {
  const res = await window.cockpit.focusInstance(id);
  if (!res.ok) return notify(res.error, 'err');
  notify('已将该独立窗口弹出并置顶聚焦');
  refreshState(false);
};

window.uiOpenInstanceFolder = async (id) => {
  const res = await window.cockpit.openDataFolder(id);
  if (!res.ok) return notify(res.error, 'err');
  notify('已在资源管理器打开该实例独立数据目录');
};

window.uiStopWindow = async (id) => {
  const res = await window.cockpit.stopInstance(id);
  if (!res.ok) return notify(res.error, 'err');
  notify('实例已停止');
  refreshState(false);
};

window.uiSetDefault = async (id) => {
  const res = await window.cockpit.setDefaultAccount(id, false);
  if (!res.ok) return notify(res.error, 'err');
  notify(`已将「${res.data.name}」设为默认账号`);
  refreshState(false);
};

window.uiCheckIp = async (id) => {
  notify('正在检测该账号的真实出口 IP...');
  const res = await window.cockpit.checkInstanceProxy(id);
  if (!res.ok || !res.data.ok) return notify(`网络检测未通过: ${res.error || res.data?.error}`, 'err');
  notify(`当前出口 IP: ${res.data.ip} · ${formatLoc(res.data.loc)} (${res.data.latencyMs} ms)`);
  refreshState(false);
};

window.uiDeleteWindow = async (id) => {
  const inst = state.instances.find((x) => x.id === id);
  const label = inst ? inst.name : id;
  const confirmed = await askConfirm({
    title: '删除账号实例',
    message: `确定删除账号「${label}」及其本地会话数据吗？此操作不可撤销。`,
    okText: '确认删除',
    danger: true,
  });
  if (!confirmed) return;

  const res = await window.cockpit.deleteInstance(id, true);
  if (!res.ok) return notify(res.error, 'err');
  uiState.chatSelectedIds.delete(id);
  notify('账号已删除');
  refreshState(false);
};

window.uiEditWindow = (id) => {
  const inst = state.instances.find((x) => x.id === id);
  if (!inst) return;
  const selectHtml = buildSingleProxySelectOptionsHtml(inst.proxy || '');
  openModal(
    `账号设置 — ${inst.name}`,
    `
    <div class="form-row">
      <label class="form-label">显示名称</label>
      <input type="text" id="fEditName" value="${esc(inst.name)}" />
    </div>
    <div class="form-row">
      <label class="form-label">账号备注 / 邮箱</label>
      <input type="text" id="fEditAcct" value="${esc(inst.accountLabel)}" />
    </div>
    <div class="form-row">
      <div style="display:flex;align-items:center;justify-content:space-between;">
        <label class="form-label">代理网络线路</label>
        <button type="button" class="btn btn-subtle btn-xs" style="padding:1px 6px;font-size:11px;" onclick="closeModal();switchTab('proxies');">管理代理</button>
      </div>
      <select id="fEditProxySelect">${selectHtml}</select>
    </div>
    <div style="display:flex;gap:8px;margin-top:6px;">
      <button type="button" class="btn btn-default" onclick="window.cockpit.openDataFolder('${esc(inst.id)}')">打开数据目录</button>
      <button type="button" class="btn btn-primary" style="flex:1;" onclick="submitEditWindow('${esc(inst.id)}')">保存设置</button>
    </div>
    `
  );
};

window.submitEditWindow = async (id) => {
  const res = await window.cockpit.updateInstance(id, {
    name: document.getElementById('fEditName').value.trim(),
    accountLabel: document.getElementById('fEditAcct').value.trim(),
    proxy: document.getElementById('fEditProxySelect').value.trim(),
  });
  if (!res.ok) return notify(res.error, 'err');
  closeModal();
  notify('设置已保存');
  refreshState(false);
};

document.getElementById('btnNewBlankWindow').addEventListener('click', () => {
  const selectHtml = buildSingleProxySelectOptionsHtml('');
  openModal(
    '新建 Muse 账号实例',
    `
    <div class="form-row">
      <label class="form-label">名称</label>
      <input type="text" id="fNewName" placeholder="例如：3号-英国运营" />
    </div>
    <div class="form-row">
      <label class="form-label">账号邮箱 (选填)</label>
      <input type="text" id="fNewAcct" placeholder="name@example.com" />
    </div>
    <div class="form-row">
      <div style="display:flex;align-items:center;justify-content:space-between;">
        <label class="form-label">代理网络线路</label>
        <button type="button" class="btn btn-subtle btn-xs" style="padding:1px 6px;font-size:11px;" onclick="closeModal();switchTab('proxies');">管理代理</button>
      </div>
      <select id="fNewProxySelect">${selectHtml}</select>
    </div>
    <button type="button" class="btn btn-primary btn-full" onclick="submitNewWindow()">创建实例</button>
    `
  );
});

window.submitNewWindow = async () => {
  const name = document.getElementById('fNewName').value.trim();
  const accountLabel = document.getElementById('fNewAcct').value.trim();
  if (!name && !accountLabel) return notify('请输入实例名称或邮箱', 'err');
  const res = await window.cockpit.createInstance({
    name: name || accountLabel,
    accountLabel,
    proxy: document.getElementById('fNewProxySelect').value.trim(),
  });
  if (!res.ok) return notify(res.error, 'err');
  closeModal();
  notify(`已创建「${res.data.name}」`);
  refreshState(false);
};

async function hideAllBg() {
  const res = await window.cockpit.hideAllToBackground();
  if (!res.ok) return notify(res.error, 'err');
  notify('所有实例窗口已收回后台静默运行');
  refreshState(false);
}

async function arrangeWindows(layout) {
  const res = await window.cockpit.tileWindows(layout);
  if (!res.ok) return notify(res.error, 'err');
  notify(`已弹出并排布 ${res.data.tiled} 个桌面窗口`);
  refreshState(false);
}

document.getElementById('btnHideAllBg').addEventListener('click', hideAllBg);
document.getElementById('btnSideHideBg').addEventListener('click', hideAllBg);
document.getElementById('btnSideTile').addEventListener('click', () => arrangeWindows('side_by_side'));
document.getElementById('btnTileSide').addEventListener('click', () => arrangeWindows('side_by_side'));

document.getElementById('btnLaunchAll').addEventListener('click', async () => {
  if (!state.instances.length) return notify('请先添加账号实例', 'err');
  notify(`正在后台静默启动 ${state.instances.length} 个实例...`);
  for (const inst of state.instances) {
    const r = await window.cockpit.launchInstance(inst.id, true, false);
    if (!r.ok) notify(`「${inst.name}」未能启动: ${r.error}`, 'err');
  }
  notify('全部实例已在后台就绪，可在「批量对话」直接 1:1 内嵌操控');
  refreshState(true);
});

// ------------------------- PAGE 5: AI Connect (Auto-Detect Local Agents + One-Click Connect) -------------------------
function renderConnectSection() {
  const allAgents = Array.isArray(state.agents) ? state.agents : [];
  const installedList = allAgents.filter((a) => a.installed);
  const connectedList = allAgents.filter((a) => a.connected);
  const uninstalledCount = Math.max(0, allAgents.length - installedList.length);

  const agSig = JSON.stringify({
    showUninst: uiState.showUninstalledAgents,
    items: allAgents.map((a) => [a.id, a.installed, a.connected, a.shortPath]),
  });

  if (agSig !== renderCache.agents) {
    renderCache.agents = agSig;
    const sumBadge = document.getElementById('agentsSummaryBadge');
    if (sumBadge) {
      sumBadge.textContent = `已识别 ${installedList.length} 款本机 AI · 已连接 ${connectedList.length} 款`;
      sumBadge.className = connectedList.length > 0 ? 'badge green' : 'badge';
    }
    const toggleBtn = document.getElementById('btnToggleUninstalledAgents');
    if (toggleBtn) {
      toggleBtn.textContent = uiState.showUninstalledAgents
        ? `隐藏未安装工具 (${uninstalledCount})`
        : `显示未安装工具 (${uninstalledCount})`;
    }

    const visibleAgents = uiState.showUninstalledAgents ? allAgents : installedList;
    const grid = document.getElementById('detectedAgentsGrid');
    if (grid) {
      if (!visibleAgents.length) {
        grid.innerHTML = `<div class="empty-hint">暂未在默认路径检测到已安装的 AI 客户端，可点击右上角「显示未安装工具」手动写入配置，或直接复制下方通用配置。</div>`;
      } else {
        grid.innerHTML = visibleAgents
          .map((a) => {
            let statusBadge = `<span class="badge">未连接</span>`;
            if (a.connected) {
              statusBadge = `<span class="badge green">已连接</span>`;
            } else if (!a.installed) {
              statusBadge = `<span class="badge" style="opacity:0.7;">未检测到安装</span>`;
            } else if (a.mode === 'copy_assist') {
              statusBadge = `<span class="badge blue">已安装 · 快捷导入</span>`;
            }

            let actionsHtml = '';
            if (a.mode === 'copy_assist') {
              actionsHtml = `
                <button type="button" class="btn btn-default btn-xs" onclick="uiAssistCopyAgent('${esc(a.id)}')">一键复制接入参数</button>
              `;
            } else if (a.connected) {
              actionsHtml = `
                <button type="button" class="btn btn-subtle btn-xs" onclick="uiDisconnectAgent('${esc(a.id)}')">断开</button>
                <button type="button" class="btn btn-default btn-xs" onclick="uiConnectAgent('${esc(a.id)}', true)">更新配置</button>
              `;
            } else {
              actionsHtml = `
                <button type="button" class="btn btn-primary btn-xs" onclick="uiConnectAgent('${esc(a.id)}', false)">${a.installed ? '一键连接' : '预写配置'}</button>
              `;
            }

            return `
              <div class="agent-card ${a.connected ? 'is-connected' : ''} ${!a.installed ? 'is-uninstalled' : ''}">
                <div class="agent-card-top">
                  <div class="agent-brand">
                    <span class="agent-mark" style="border-color:${esc(a.accent)}55;background:${esc(a.accent)}22;color:#f8fafc;">${esc(a.mark)}</span>
                    <div class="agent-title-box">
                      <span class="agent-name" title="${esc(a.name)}">${esc(a.name)}</span>
                      <span class="agent-cat">${esc(a.category)}</span>
                    </div>
                  </div>
                  ${statusBadge}
                </div>
                <div class="agent-path-bar" title="${esc(a.configPath)}">
                  <span class="agent-path-txt">${esc(a.shortPath || a.configPath)}</span>
                  <button type="button" class="agent-path-open" onclick="uiOpenAgentConfig('${esc(a.id)}')">定位</button>
                </div>
                <div class="agent-actions">
                  ${actionsHtml}
                </div>
              </div>
            `;
          })
          .join('');
      }
    }
  }

  if (state.snippets) {
    const sSig = state.snippets.stdioJson + state.snippets.streamableHttpJson;
    if (sSig !== renderCache.snippets) {
      renderCache.snippets = sSig;
      document.getElementById('preStdio').textContent = state.snippets.stdioJson;
      document.getElementById('preHttp').textContent = state.snippets.streamableHttpJson;
      document.getElementById('preClaude').textContent = state.snippets.claudeCodeCmd;
    }
  }

  const lSig = JSON.stringify((state.logs || []).slice(0, 12));
  if (lSig !== renderCache.logs) {
    renderCache.logs = lSig;
    const box = document.getElementById('auditContainer');
    if (!state.logs || !state.logs.length) {
      box.innerHTML = `<div class="empty-hint">暂无操作记录</div>`;
    } else {
      box.innerHTML = state.logs
        .slice(0, 12)
        .map((l) => {
          const isAi = String(l.source || '').includes('mcp') || String(l.source || '').includes('http');
          return `
          <div class="log-item">
            <span class="log-time">${esc((l.ts || '').slice(11, 19))}</span>
            <span class="badge ${isAi ? 'blue' : ''}" style="font-size:10.5px;padding:1px 6px;">${isAi ? '外部 AI' : '手动'}</span>
            <span class="log-detail" style="color:#e5e7eb;">${esc(l.summary || l.action)}</span>
          </div>
        `;
        })
        .join('');
    }
  }
}

document.getElementById('btnJumpFullLogs').addEventListener('click', () => switchTab('logs'));

// ------------------------- PAGE 6: Dual-Layer Operation Logs (Plain Summary + Pro Tech JSON) -------------------------
function formatSourceLabel(src) {
  const s = String(src || '').toLowerCase();
  if (s === 'stdio-mcp') return { badge: '外部 AI', cls: 'blue', channel: 'Stdio MCP 协议通道' };
  if (s === 'http-mcp') return { badge: '外部 AI', cls: 'blue', channel: 'Streamable HTTP MCP (:18990/mcp)' };
  if (s === 'http-rest') return { badge: '外部接口', cls: 'blue', channel: '本地 HTTP REST API' };
  if (s === 'system') return { badge: '系统保护', cls: 'green', channel: '内置端口与环境守护层' };
  return { badge: '手动操作', cls: '', channel: '控制台桌面界面 (UI IPC)' };
}

function renderLogsSection() {
  const fullSig = JSON.stringify({
    flt: uiState.logFilter,
    allOpen: uiState.expandAllTech,
    openIds: Array.from(uiState.expandedLogIds),
    list: (state.logs || []).map((l) => [l.id, l.ts, l.ok, l.summary]),
  });
  if (fullSig === renderCache.fullLogs) return;
  renderCache.fullLogs = fullSig;

  const box = document.getElementById('fullLogsContainer');
  if (!box) return;
  const all = state.logs || [];
  const filtered = all.filter((l) => {
    const src = String(l.source || '').toLowerCase();
    const isAi = src.includes('mcp') || src.includes('http');
    if (uiState.logFilter === 'ai') return isAi;
    if (uiState.logFilter === 'ui') return src === 'ui';
    if (uiState.logFilter === 'proxy') return l.category === 'proxy';
    if (uiState.logFilter === 'account') return l.category === 'account' || l.category === 'auth';
    if (uiState.logFilter === 'chat') return l.category === 'chat';
    return true;
  });

  if (!filtered.length) {
    box.innerHTML = `<div class="panel"><p class="empty-hint">当前分类下暂无操作记录。无论是你在界面上的操作，还是外部 AI 通过 MCP 导入代理、切换账号或发送对话，都会实时以直白中文记录在此处。</p></div>`;
    return;
  }

  box.innerHTML = filtered
    .map((l) => {
      const lid = String(l.id || l.ts);
      const isOpen = uiState.expandAllTech || uiState.expandedLogIds.has(lid);
      const srcInfo = formatSourceLabel(l.source);
      const ok = l.ok !== false;
      const timeStr = (l.ts || '').replace('T', ' ').slice(0, 19);
      const shortTime = (l.ts || '').slice(11, 19);
      const durTxt = typeof l.durationMs === 'number' ? `${l.durationMs} ms` : '';

      return `
        <div class="dual-log-card ${ok ? '' : 'is-err'}">
          <div class="dual-log-main">
            <span class="mono" style="color:#6b7280;flex-shrink:0;">${esc(shortTime)}</span>
            <span class="status-dot ${ok ? 'online' : 'pending'}" style="${ok ? '' : 'background:#ef4444;'}"></span>
            <span class="badge ${srcInfo.cls}">${esc(srcInfo.badge)}</span>
            <span class="dual-log-summary">${esc(l.summary || l.action)}</span>
            ${durTxt ? `<span class="dual-log-dur">${esc(durTxt)}</span>` : ''}
            <button type="button" class="btn btn-subtle btn-xs" onclick="uiToggleLogTech('${esc(lid)}')">
              ${isOpen ? '收起详情' : '技术详情'}
            </button>
          </div>
          ${
            isOpen
              ? `
              <div class="dual-log-tech">
                <div class="tech-meta-row">
                  <span>调用时间：<code>${esc(timeStr)}</code></span>
                  <span>通信通道：<code>${esc(srcInfo.channel)}</code></span>
                  <span>底层接口：<code>${esc(l.action)}</code></span>
                  <span>执行结果：<code style="color:${ok ? '#34d399' : '#fca5a5'};">${ok ? '成功 (OK)' : '未通过 (ERROR)'}</code>${durTxt ? ` · 耗时 <code>${esc(durTxt)}</code>` : ''}</span>
                </div>
                <div class="tech-json-grid">
                  <div class="tech-json-box">
                    <span class="tech-json-label">请求参数 (Request Payload)</span>
                    <pre class="code-block">${esc(JSON.stringify(l.request ?? {}, null, 2))}</pre>
                  </div>
                  <div class="tech-json-box">
                    <span class="tech-json-label">响应数据 (Response Summary)</span>
                    <pre class="code-block">${esc(JSON.stringify(l.response ?? {}, null, 2))}</pre>
                  </div>
                </div>
              </div>
            `
              : ''
          }
        </div>
      `;
    })
    .join('');
}

window.uiToggleLogTech = (lid) => {
  if (uiState.expandAllTech) {
    uiState.expandAllTech = false;
    document.getElementById('btnToggleAllTech').textContent = '展开全部技术详情';
    uiState.expandedLogIds.clear();
  } else if (uiState.expandedLogIds.has(lid)) {
    uiState.expandedLogIds.delete(lid);
  } else {
    uiState.expandedLogIds.add(lid);
  }
  renderCache.fullLogs = '';
  renderLogsSection();
};

document.querySelectorAll('.log-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    uiState.logFilter = chip.dataset.lf;
    document.querySelectorAll('.log-chip').forEach((c) => c.classList.toggle('active', c === chip));
    chip.blur();
    renderCache.fullLogs = '';
    renderLogsSection();
  });
});

document.getElementById('btnToggleAllTech').addEventListener('click', (e) => {
  uiState.expandAllTech = !uiState.expandAllTech;
  e.currentTarget.textContent = uiState.expandAllTech ? '收起全部技术详情' : '展开全部技术详情';
  e.currentTarget.blur();
  renderCache.fullLogs = '';
  renderLogsSection();
});

document.getElementById('btnClearLogs').addEventListener('click', async () => {
  const ok = await askConfirm({
    title: '清空操作日志',
    message: '确定要清空所有历史操作记录吗？',
    okText: '确认清空',
    danger: true,
  });
  if (!ok) return;
  await window.cockpit.clearLogs();
  uiState.expandedLogIds.clear();
  notify('操作日志已清空');
  refreshState(false);
});

window.uiConnectAgent = async (agentId, isRefresh = false) => {
  const res = await window.cockpit.connectAiAgent(agentId);
  if (!res.ok) return notify(res.error, 'err');
  notify(
    isRefresh
      ? `已更新「${res.data.name}」的 MCP 服务配置与控制技能`
      : `已一键连接「${res.data.name}」（新开对话即可直接调用 MCP）`
  );
  await refreshState(false);
};

window.uiDisconnectAgent = async (agentId) => {
  const target = (state.agents || []).find((a) => a.id === agentId);
  const res = await window.cockpit.disconnectAiAgent(agentId);
  if (!res.ok) return notify(res.error, 'err');
  notify(`已从「${target ? target.name : agentId}」断开并移除 MCP 配置`);
  await refreshState(false);
};

window.uiOpenAgentConfig = async (agentId) => {
  const target = (state.agents || []).find((a) => a.id === agentId);
  if (!target || !target.configPath) return;
  const res = await window.cockpit.openAgentConfigPath(target.configPath);
  if (!res.ok) return notify(res.error, 'err');
};

window.uiAssistCopyAgent = async (agentId) => {
  const target = (state.agents || []).find((a) => a.id === agentId);
  const httpUrl = state.snippets?.gatewayUrl || 'http://127.0.0.1:18990/mcp';
  await window.cockpit.copyText(httpUrl);
  openModal(
    `快速接入 ${target ? target.name : '客户端'}`,
    `
    <p style="font-size:13px;color:var(--text-secondary);line-height:1.6;margin-bottom:10px;">
      该客户端采用内置本地数据库存储设置，为保障你的原有数据安全，已自动复制流式 HTTP MCP 地址到剪贴板：
    </p>
    <pre class="code-block single-line" style="margin-bottom:12px;">${esc(httpUrl)}</pre>
    <p style="font-size:12.5px;color:var(--text-secondary);line-height:1.6;">
      打开 <strong>${esc(target ? target.name : '客户端')}</strong> &rarr; <strong>设置</strong> &rarr; <strong>MCP 服务器</strong> &rarr; 点击添加并选择 <code>Streamable HTTP</code>，粘贴上方地址保存即可连接。
    </p>
    <div class="modal-footer" style="justify-content:flex-end;">
      <button type="button" class="btn btn-default" onclick="window.cockpit.copyText(state.snippets?.stdioJson||'');notify('已复制完整 JSON 配置');">复制 JSON 格式</button>
      <button type="button" class="btn btn-primary" onclick="closeModal()">完成</button>
    </div>
    `,
    500
  );
};

document.getElementById('btnToggleUninstalledAgents').addEventListener('click', (e) => {
  uiState.showUninstalledAgents = !uiState.showUninstalledAgents;
  e.currentTarget.blur();
  renderCache.agents = '';
  renderConnectSection();
});

document.getElementById('btnRescanAgents').addEventListener('click', async (e) => {
  e.currentTarget.blur();
  const res = await window.cockpit.listAiAgents(true);
  if (!res.ok) return notify(res.error, 'err');
  state.agents = res.data || [];
  renderCache.agents = '';
  renderUI();
  const instCount = state.agents.filter((a) => a.installed).length;
  notify(`重新扫描完成：在本机识别到 ${instCount} 款 AI 工具`);
});

document.getElementById('btnConnectAllAgents').addEventListener('click', async (e) => {
  e.currentTarget.blur();
  const res = await window.cockpit.connectAllAiAgents();
  if (!res.ok) return notify(res.error, 'err');
  const names = (res.data.connected || []).map((x) => x.name).join('、');
  if (res.data.errors && res.data.errors.length) {
    notify(`已连接 ${res.data.connectedCount} 款 (${names})，${res.data.errors.length} 款跳过`, 'err');
  } else {
    notify(`已一键连接全部 ${res.data.connectedCount} 款本机 AI 工具：${names}`);
  }
  await refreshState(false);
});

document.getElementById('btnCopyStdio').addEventListener('click', async () => {
  await window.cockpit.copyText(state.snippets?.stdioJson || '');
  notify('配置已复制');
});

document.getElementById('btnCopyHttp').addEventListener('click', async () => {
  await window.cockpit.copyText(state.snippets?.streamableHttpJson || '');
  notify('配置已复制');
});

document.getElementById('btnCopyClaude').addEventListener('click', async () => {
  await window.cockpit.copyText(state.snippets?.claudeCodeCmd || '');
  notify('命令已复制');
});

document.getElementById('btnUpdateFromPkg').addEventListener('click', async () => {
  const res = await window.cockpit.importInstaller();
  if (!res.ok) return notify(res.error, 'err');
  if (res.data && !res.data.canceled) {
    notify('客户端组件版本已更新');
    refreshState(false);
  }
});

// Initial load
refreshState(true);
