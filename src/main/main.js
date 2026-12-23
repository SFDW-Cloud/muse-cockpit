'use strict';
/**
 * Muse Cockpit — Electron Main Process.
 * - Native 1:1 zero-latency Win32 `SetParent` child window embedding for genuine Muse Desktop control.
 * - Zero black-screen window switching (disables GPU frame eviction & occlusion throttling).
 * - Real-time push synchronization (`cockpit:pushUpdate`) via EventEmitter, fs.watch, and 2s live monitor.
 */
const { app, BrowserWindow, ipcMain, dialog, clipboard, shell, screen, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');

if (process.platform === 'win32') {
  app.setAppUserModelId('MuseCockpit.Desktop');
}

function resolveAppIconPath() {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'icon.ico') : '',
    path.resolve(__dirname, '..', 'assets', 'icon.ico'),
    path.resolve(__dirname, '..', 'assets', 'icon.png'),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return undefined;
}

app.commandLine.appendSwitch(
  'disable-features',
  'CalculateNativeWindowOcclusion,WinUseBrowserSpellChecker,IntensiveWakeUpThrottling'
);
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-background-timer-throttling');

const { InstanceManager, checkProxyExitIpAsync } = require('../core/instance-manager');
const { autoDetectProxyProtocol } = require('../core/proxy-relay');
const { ChatController } = require('../core/chat-controller');
const { GatewayServer, DEFAULT_GATEWAY_PORT } = require('../core/gateway-server');
const {
  getRuntimeStatus,
  buildMultiDesktopRuntime,
  installFromArchiveOrBundle,
} = require('../core/runtime-builder');
const {
  buildClientSnippets,
  installAntigravityPlugin,
  detectInstalledAiAgents,
  connectAiAgent,
  disconnectAiAgent,
  connectAllInstalledAgents,
} = require('../core/client-injector');

const manager = new InstanceManager();
const chat = new ChatController(manager);
const gateway = new GatewayServer(manager, chat, DEFAULT_GATEWAY_PORT);

let mainWindow = null;
let gatewayInfo = { running: false, port: DEFAULT_GATEWAY_PORT };
let pushTimer = null;
let monitorTimer = null;
let lastLiveFingerprint = '';
let pushing = false;
let isClosingSafe = false;
let lastClientEmbedSlots = [];
let embedApplyTimer = null;
let lastResizeThrottleAt = 0;

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function getMainWindowHwndString() {
  if (!mainWindow || mainWindow.isDestroyed()) return '';
  const buf = mainWindow.getNativeWindowHandle();
  if (buf.length >= 8) {
    return buf.readBigUInt64LE(0).toString();
  }
  return String(buf.readUInt32LE(0));
}

async function applyCurrentEmbedSlots(force = false) {
  if (!mainWindow || mainWindow.isDestroyed()) return { embedded: 0 };
  const hwndStr = getMainWindowHwndString();
  if (!hwndStr) return { embedded: 0 };
  if (mainWindow.isMinimized() || !mainWindow.isVisible() || !Array.isArray(lastClientEmbedSlots) || !lastClientEmbedSlots.length) {
    return manager.syncEmbeddedWindows(hwndStr, [], force);
  }
  const cb = mainWindow.getContentBounds();
  const clientOriginSr = screen.dipToScreenRect(mainWindow, {
    x: Math.round(cb.x),
    y: Math.round(cb.y),
    width: 10,
    height: 10,
  });
  const physSlots = lastClientEmbedSlots.map((s) => {
    if (typeof s.relX === 'number' && typeof s.relW === 'number') {
      return {
        instanceId: s.instanceId,
        x: Math.round(s.relX),
        y: Math.round(s.relY),
        w: Math.max(200, Math.round(s.relW)),
        h: Math.max(160, Math.round(s.relH)),
        rel: 1,
      };
    }
    if (typeof s.cssX === 'number' && typeof s.cssW === 'number') {
      const dipRect = {
        x: Math.round(cb.x + s.cssX),
        y: Math.round(cb.y + s.cssY),
        width: Math.max(200, Math.round(s.cssW)),
        height: Math.max(160, Math.round(s.cssH)),
      };
      const sr = screen.dipToScreenRect(mainWindow, dipRect);
      // Always pass relative physical offset (rel: 1) from owner client origin so in-flight IPC NEVER snaps back to stale screen coords!
      return {
        instanceId: s.instanceId,
        x: sr.x - clientOriginSr.x,
        y: sr.y - clientOriginSr.y,
        w: sr.width,
        h: sr.height,
        rel: 1,
      };
    }
    return s;
  });
  return manager.syncEmbeddedWindows(hwndStr, physSlots, force);
}

function scheduleNativeEmbedReposition(delayMs = 12) {
  if (embedApplyTimer) clearTimeout(embedApplyTimer);
  embedApplyTimer = setTimeout(() => {
    applyCurrentEmbedSlots().catch(() => {});
  }, delayMs);
}

function handleRealtimeResizeSync() {
  const now = Date.now();
  if (now - lastResizeThrottleAt >= 20) {
    lastResizeThrottleAt = now;
    applyCurrentEmbedSlots().catch(() => {});
  }
  scheduleNativeEmbedReposition(40);
}

async function buildOverviewPayload(probeLive = false, forceRescanAgents = false) {
  const instances = await manager.listInstances(probeLive);
  return {
    runtime: getRuntimeStatus({ fast: true }),
    gateway: gatewayInfo,
    instances,
    proxies: manager.listProxies(),
    snapshots: manager.listSnapshots(),
    logs: manager.getAuditLogs(120),
    snippets: buildClientSnippets(gatewayInfo.port),
    agents: detectInstalledAiAgents(gatewayInfo.port, forceRescanAgents),
  };
}

async function pushRealtimeOverview(force = false) {
  if (!mainWindow || mainWindow.isDestroyed() || pushing) return;
  pushing = true;
  try {
    const payload = await buildOverviewPayload(false);
    const fp = JSON.stringify({
      inst: payload.instances.map((i) => [
        i.id, i.name, i.running, i.desktopVisible, i.windowMode, i.authState, i.hasSavedAuth, i.isDefault,
        i.accountLabel, i.userId, i.proxy, i.lastExitIp, i.lastExitLoc,
      ]),
      px: payload.proxies,
      gw: payload.gateway,
      ag: (payload.agents || []).map((a) => [a.id, a.installed, a.connected]),
      logCount: payload.logs.length,
      logTop: payload.logs[0]?.id || payload.logs[0]?.ts || '',
    });
    if (force || fp !== lastLiveFingerprint) {
      lastLiveFingerprint = fp;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('cockpit:pushUpdate', payload);
      }
    }

    // Self-healing embed watchdog: if mainWindow is visible & has active embed slots,
    // automatically re-mount any running target instance that drifted out of 'embedded' mode!
    if (
      mainWindow &&
      !mainWindow.isDestroyed() &&
      !mainWindow.isMinimized() &&
      mainWindow.isVisible() &&
      Array.isArray(lastClientEmbedSlots) &&
      lastClientEmbedSlots.length > 0
    ) {
      const drifted = lastClientEmbedSlots.some((s) => {
        const hit = payload.instances.find((i) => i.id === s.instanceId);
        return Boolean(hit && hit.running && hit.windowMode !== 'embedded');
      });
      if (drifted) {
        applyCurrentEmbedSlots(true).catch(() => {});
      }
    }
  } catch {
  } finally {
    pushing = false;
  }
}

function schedulePush(delayMs = 60) {
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => pushRealtimeOverview(true), delayMs);
}

function startRealtimeMonitors() {
  manager.on('change', () => schedulePush(40));

  try {
    fs.watch(manager.home, (_eventType, filename) => {
      if (!filename || filename.startsWith('cockpit-state.json')) {
        // Invalidate cached snapshot so external Stdio MCP writes on disk are picked up in <100ms!
        manager._lastGoodState = null;
        schedulePush(90);
      }
    });
  } catch {}

  monitorTimer = setInterval(() => {
    pushRealtimeOverview(false);
  }, 2000);
}

function createMainWindow() {
  const iconPath = resolveAppIconPath();
  mainWindow = new BrowserWindow({
    width: 1260,
    height: 820,
    minWidth: 1000,
    minHeight: 660,
    show: false,
    icon: iconPath,
    backgroundColor: '#111318',
    title: 'Muse Cockpit',
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#15181f',
      symbolColor: '#9ca3af',
      height: 38,
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (mainWindow) {
      if (iconPath && process.platform === 'win32') {
        try { mainWindow.setIcon(nativeImage.createFromPath(iconPath)); } catch {}
      }
      mainWindow.show();
    }
  });

  mainWindow.on('focus', () => {
    pushRealtimeOverview(false);
  });

  // During live window dragging, MuseHost.cs's native Win32 SetWinEventHook(EVENT_OBJECT_LOCATIONCHANGE)
  // tracks ownerHwnd synchronously in <0.05ms within the exact same DWM frame; only verify settle after drag stops!
  mainWindow.on('move', () => scheduleNativeEmbedReposition(160));
  mainWindow.on('resize', () => handleRealtimeResizeSync());
  mainWindow.on('minimize', () => scheduleNativeEmbedReposition(0));
  mainWindow.on('restore', () => {
    setTimeout(() => applyCurrentEmbedSlots(true).catch(() => {}), 35);
  });

  // Safely detach any SetParent-embedded child Muse windows BEFORE parent HWND destroys!
  mainWindow.on('close', (e) => {
    if (isClosingSafe) return;
    e.preventDefault();
    isClosingSafe = true;
    manager
      .detachAllEmbedded()
      .catch(() => {})
      .finally(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.destroy();
        }
      });
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

function registerIpcHandlers() {
  const wrap = (fn) => async (_ev, ...args) => {
    try {
      const data = await fn(...args);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  };

  const wrapLogged = (actionName, fn, extractReq = (a) => a[0] || {}) => async (_ev, ...args) => {
    const t0 = Date.now();
    try {
      const data = await fn(...args);
      manager.recordStructuredLog({
        source: 'ui',
        action: actionName,
        ok: true,
        durationMs: Date.now() - t0,
        request: extractReq(args),
        response: data,
      });
      return { ok: true, data };
    } catch (err) {
      manager.recordStructuredLog({
        source: 'ui',
        action: actionName,
        ok: false,
        durationMs: Date.now() - t0,
        request: extractReq(args),
        error: err.message || String(err),
      });
      return { ok: false, error: err.message || String(err) };
    }
  };

  ipcMain.handle('cockpit:overview', wrap(async (probeLive = false) => buildOverviewPayload(probeLive)));
  ipcMain.handle('log:clear', wrap(async () => manager.clearAuditLogs()));

  // Native 1:1 Win32 borderless owned-window embedding synchronization
  ipcMain.handle('embed:sync', wrap(async (payload) => {
    if (Array.isArray(payload)) {
      lastClientEmbedSlots = payload;
      return applyCurrentEmbedSlots(false);
    }
    lastClientEmbedSlots = Array.isArray(payload?.slots) ? payload.slots : [];
    return applyCurrentEmbedSlots(Boolean(payload?.force));
  }));

  ipcMain.handle('runtime:build', wrap(async (force) => buildMultiDesktopRuntime(Boolean(force))));
  ipcMain.handle('runtime:importDialog', wrap(async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择 Muse 安装包 (.zip / .msixbundle / .msix)',
      filters: [{ name: 'Muse 安装包', extensions: ['zip', 'msixbundle', 'msix'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    return installFromArchiveOrBundle(res.filePaths[0]);
  }));

  ipcMain.handle('instance:list', wrap(async (probeLive = true) => manager.listInstances(probeLive)));
  ipcMain.handle('instance:create', wrapLogged('ui:instance.create', async (payload) => manager.createInstance(payload)));
  ipcMain.handle('instance:update', wrapLogged('ui:instance.update', async ({ id, patch }) => manager.updateInstance(id, patch)));
  ipcMain.handle('instance:setDefault', wrapLogged('ui:instance.setDefault', async ({ id, launchWindow }) =>
    manager.setDefaultAccount(id, { launchWindow: Boolean(launchWindow) })
  ));
  ipcMain.handle('instance:delete', wrapLogged('ui:instance.delete', async ({ id, removeData }) => {
    const rec = manager.getInstanceRecord(id);
    const out = await manager.deleteInstance(id, removeData);
    return { ...out, name: rec.name };
  }, (a) => ({ id: a[0]?.id })));
  ipcMain.handle('instance:launch', wrapLogged('ui:instance.launch', async ({ id, verifyProxy, showDesktopWindow }) =>
    manager.launchInstance(id, { verifyProxy, showDesktopWindow: Boolean(showDesktopWindow) })
  ));
  ipcMain.handle('instance:stop', wrapLogged('ui:instance.stop', async (id) => manager.stopInstance(id), (a) => ({ id: a[0] })));
  ipcMain.handle('instance:focus', wrap(async (id) => manager.focusWindow(id)));
  ipcMain.handle('instance:setVisible', wrapLogged('ui:window.setVisible', async ({ id, visible }) =>
    manager.setDesktopWindowVisible(id, Boolean(visible))
  ));
  ipcMain.handle('instance:hideAllBg', wrapLogged('ui:window.hideAll', async () => manager.hideAllToBackground()));
  ipcMain.handle('instance:tile', wrapLogged('ui:window.tile', async (layout) => manager.tileWindows(layout), (a) => ({ layout: a[0] })));
  ipcMain.handle('instance:openFolder', wrap(async (id) => {
    const rec = manager.getInstanceRecord(id);
    await shell.openPath(rec.dataDir);
    return { opened: rec.dataDir };
  }));
  ipcMain.handle('instance:checkProxy', wrap(async (id) => {
    const rec = manager.getInstanceRecord(id);
    const res = await checkProxyExitIpAsync(rec.proxy);
    if (res.ok) {
      manager.updateInstance(id, { lastExitIp: res.ip, lastExitLoc: res.loc });
      await manager._brandWindowTitle(manager.getInstanceRecord(id));
    }
    return res;
  }));
  ipcMain.handle('instance:nativeAuth', wrap(async ({ id, cmd, val }) =>
    manager.nativeAuthAction(id, cmd, val)
  ));
  ipcMain.handle('instance:getLocalAgent', wrap(async (id) => manager.getLocalAgentPermissions(id)));
  ipcMain.handle('instance:setLocalAgent', wrapLogged('ui:instance.localAgent', async ({ id, enabled, policy }) =>
    manager.setLocalAgentPermissions(id, { enabled: Boolean(enabled), ...(policy || {}) })
  ));

  ipcMain.handle('protocol:login', wrapLogged('ui:protocol.login', async (payload) => manager.protocolLogin(payload)));
  ipcMain.handle('protocol:sendOtp', wrapLogged('ui:protocol.sendOtp', async (payload) => manager.protocolSendOtp(payload)));
  ipcMain.handle('protocol:confirmOtp', wrapLogged('ui:protocol.confirmOtp', async (payload) => manager.protocolConfirmOtp(payload)));

  ipcMain.handle('proxy:list', wrap(async () => manager.listProxies()));
  ipcMain.handle('proxy:add', wrapLogged('ui:proxy.add', async (payload) => manager.addProxy(payload)));
  ipcMain.handle('proxy:update', wrapLogged('ui:proxy.update', async ({ id, patch }) => manager.updateProxy(id, patch)));
  ipcMain.handle('proxy:importBatch', wrapLogged('ui:proxy.importBatch', async ({ rawText }) =>
    manager.importProxiesBatch(rawText)
  ));
  ipcMain.handle('proxy:delete', wrapLogged('ui:proxy.delete', async (id) => manager.deleteProxy(id), (a) => ({ proxy_id: a[0] })));
  ipcMain.handle('proxy:test', wrapLogged('ui:proxy.test', async (id) => manager.testProxyById(id), (a) => ({ proxy_id: a[0] })));
  ipcMain.handle('proxy:testRaw', wrap(async (payload) => {
    const norm = await autoDetectProxyProtocol(payload);
    const chk = await checkProxyExitIpAsync(norm.url);
    return {
      ...chk,
      detectedProtocol: String(norm.protocol || '').toUpperCase(),
      resolvedName: norm.name,
      displayEndpoint: norm.displayEndpoint,
    };
  }));
  ipcMain.handle('proxy:testAll', wrap(async () => {
    const all = manager.listProxies();
    return Promise.all(all.map((p) => manager.testProxyById(p.id)));
  }));

  ipcMain.handle('chat:read', wrap(async ({ instanceId, limit }) => chat.readConversation(instanceId, limit || 20)));
  ipcMain.handle('chat:send', wrapLogged('ui:chat.send', async ({ instanceId, message, waitForReply, timeoutSec }) =>
    chat.sendMessage(instanceId, message, { waitForReply, timeoutSec })
  ));
  ipcMain.handle('chat:broadcast', wrapLogged('ui:chat.broadcast', async ({ message, instanceIds, waitForReply, timeoutSec }) =>
    chat.broadcastMessage(message, { instanceIds, waitForReply, timeoutSec })
  ));
  ipcMain.handle('chat:new', wrapLogged('ui:chat.new', async (instanceId) => chat.newChat(instanceId), (a) => ({ instanceId: a[0] })));
  ipcMain.handle('chat:click', wrap(async ({ instanceId, buttonText }) => chat.clickButton(instanceId, buttonText)));
  ipcMain.handle('chat:screenshot', wrap(async (instanceId) => chat.screenshot(instanceId)));
  ipcMain.handle('chat:liveFrame', wrap(async ({ instanceId, quality }) => chat.liveFrame(instanceId, { quality: quality || 74 })));
  ipcMain.handle('chat:remoteInput', wrap(async ({ instanceId, payload }) => chat.remoteInput(instanceId, payload)));
  ipcMain.handle('dialog:pickFiles', wrap(async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择要上传至 Muse 的本地文件（可多选）',
      properties: ['openFile', 'multiSelections'],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true, files: [] };
    const files = res.filePaths.map((fp) => {
      let size = 0;
      try { size = fs.statSync(fp).size; } catch {}
      return { path: fp, name: path.basename(fp), size, isDirectory: false };
    });
    return { canceled: false, files };
  }));
  ipcMain.handle('dialog:pickFolder', wrap(async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择要打包上传至 Muse 的本地文件夹',
      properties: ['openDirectory'],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true, files: [] };
    const fp = res.filePaths[0];
    return { canceled: false, files: [{ path: fp, name: path.basename(fp) + ' (文件夹自动打包.zip)', size: 0, isDirectory: true }] };
  }));
  ipcMain.handle('chat:uploadFiles', wrapLogged('ui:chat.uploadFiles', async ({ instanceId, instanceIds, filePaths, message, waitForReply, timeoutSec, autoSend }) => {
    const opts = {
      message: message || '',
      waitForReply: Boolean(waitForReply),
      timeoutSec: Number(timeoutSec) || 120,
      autoSend: autoSend !== false,
    };
    if (Array.isArray(instanceIds) && instanceIds.length > 1) {
      return chat.broadcastFiles(filePaths, { ...opts, instanceIds });
    }
    const targetId = instanceId || (Array.isArray(instanceIds) ? instanceIds[0] : '');
    return chat.uploadFiles(targetId, filePaths, opts);
  }));

  ipcMain.handle('mcp:installAntigravity', wrap(async () => installAntigravityPlugin()));
  ipcMain.handle('mcp:listAgents', wrap(async (forceRescan = false) =>
    detectInstalledAiAgents(gatewayInfo.port, Boolean(forceRescan))
  ));
  ipcMain.handle('mcp:connectAgent', wrap(async (agentId) => {
    const res = connectAiAgent(agentId, gatewayInfo.port);
    if (res.mode === 'auto') {
      manager.recordStructuredLog({
        source: 'ui',
        action: 'ui:agent.connect',
        category: 'system',
        ok: true,
        summary: `已一键连接本机 AI 工具「${res.name}」，写入 MCP 服务配置 (${res.configPath})`,
        request: { agentId },
        response: res,
      });
    }
    schedulePush(30);
    return res;
  }));
  ipcMain.handle('mcp:disconnectAgent', wrap(async (agentId) => {
    const res = disconnectAiAgent(agentId);
    manager.recordStructuredLog({
      source: 'ui',
      action: 'ui:agent.disconnect',
      category: 'system',
      ok: true,
      summary: `已从本机 AI 工具「${res.name}」移除 Muse Cockpit MCP 配置`,
      request: { agentId },
      response: res,
    });
    schedulePush(30);
    return res;
  }));
  ipcMain.handle('mcp:connectAllAgents', wrap(async () => {
    const res = connectAllInstalledAgents(gatewayInfo.port);
    manager.recordStructuredLog({
      source: 'ui',
      action: 'ui:agent.connectAll',
      category: 'system',
      ok: true,
      summary: `已一键连接本机 ${res.connectedCount} 款 AI 工具 (${res.connected.map((x) => x.name).join('、') || '无'})`,
      request: {},
      response: res,
    });
    schedulePush(30);
    return res;
  }));
  ipcMain.handle('mcp:openConfigPath', wrap(async (targetPath) => {
    const p = String(targetPath || '').trim();
    if (!p) throw new Error('路径为空');
    if (fs.existsSync(p)) {
      const st = fs.statSync(p);
      if (st.isDirectory()) await shell.openPath(p);
      else shell.showItemInFolder(p);
      return { opened: p };
    }
    const dir = path.dirname(p);
    if (fs.existsSync(dir)) {
      await shell.openPath(dir);
      return { opened: dir };
    }
    throw new Error('该配置文件尚未生成');
  }));
  ipcMain.handle('mcp:copyText', wrap(async (txt) => {
    clipboard.writeText(String(txt || ''));
    return { copied: true };
  }));
  ipcMain.handle('mcp:readClipboard', wrap(async () => clipboard.readText()));
}

app.whenReady().then(async () => {
  try {
    const st = getRuntimeStatus({ fast: true });
    if (!st.ready) {
      buildMultiDesktopRuntime(false);
    }
  } catch {}

  gatewayInfo = await gateway.start();
  registerIpcHandlers();
  createMainWindow();
  startRealtimeMonitors();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', async () => {
  if (monitorTimer) clearInterval(monitorTimer);
  await manager.detachAllEmbedded().catch(() => {});
  await gateway.stop();
  if (process.platform !== 'darwin') app.quit();
});
