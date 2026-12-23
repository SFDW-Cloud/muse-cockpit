'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('cockpit', {
  overview: (probeLive) => ipcRenderer.invoke('cockpit:overview', probeLive),
  clearLogs: () => ipcRenderer.invoke('log:clear'),
  onPushUpdate: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('cockpit:pushUpdate', handler);
    return () => ipcRenderer.removeListener('cockpit:pushUpdate', handler);
  },

  // Native 1:1 Win32 SetParent child window embedding sync
  syncEmbedSlots: (slots, force = false) => ipcRenderer.invoke('embed:sync', { slots, force }),

  buildRuntime: (force) => ipcRenderer.invoke('runtime:build', force),
  importInstaller: () => ipcRenderer.invoke('runtime:importDialog'),

  listInstances: (probeLive) => ipcRenderer.invoke('instance:list', probeLive),
  createInstance: (payload) => ipcRenderer.invoke('instance:create', payload),
  updateInstance: (id, patch) => ipcRenderer.invoke('instance:update', { id, patch }),
  setDefaultAccount: (id, launchWindow = false) => ipcRenderer.invoke('instance:setDefault', { id, launchWindow }),
  deleteInstance: (id, removeData = true) => ipcRenderer.invoke('instance:delete', { id, removeData }),
  launchInstance: (id, verifyProxy = true, showDesktopWindow = false) =>
    ipcRenderer.invoke('instance:launch', { id, verifyProxy, showDesktopWindow }),
  stopInstance: (id) => ipcRenderer.invoke('instance:stop', id),
  focusInstance: (id) => ipcRenderer.invoke('instance:focus', id),
  setWindowVisible: (id, visible) => ipcRenderer.invoke('instance:setVisible', { id, visible }),
  hideAllToBackground: () => ipcRenderer.invoke('instance:hideAllBg'),
  tileWindows: (layout) => ipcRenderer.invoke('instance:tile', layout),
  openDataFolder: (id) => ipcRenderer.invoke('instance:openFolder', id),
  checkInstanceProxy: (id) => ipcRenderer.invoke('instance:checkProxy', id),
  nativeAuth: (id, cmd, val = '') => ipcRenderer.invoke('instance:nativeAuth', { id, cmd, val }),
  getLocalAgent: (id) => ipcRenderer.invoke('instance:getLocalAgent', id),
  setLocalAgent: (id, enabled, policy = {}) => ipcRenderer.invoke('instance:setLocalAgent', { id, enabled, policy }),

  protocolLogin: (payload) => ipcRenderer.invoke('protocol:login', payload),
  protocolSendOtp: (payload) => ipcRenderer.invoke('protocol:sendOtp', payload),
  protocolConfirmOtp: (payload) => ipcRenderer.invoke('protocol:confirmOtp', payload),

  listProxies: () => ipcRenderer.invoke('proxy:list'),
  addProxy: (payload) => ipcRenderer.invoke('proxy:add', payload),
  updateProxy: (id, patch) => ipcRenderer.invoke('proxy:update', { id, patch }),
  importProxiesBatch: (rawText) => ipcRenderer.invoke('proxy:importBatch', { rawText }),
  deleteProxy: (id) => ipcRenderer.invoke('proxy:delete', id),
  testProxy: (id) => ipcRenderer.invoke('proxy:test', id),
  testProxyRaw: (payload) => ipcRenderer.invoke('proxy:testRaw', payload),
  testAllProxies: () => ipcRenderer.invoke('proxy:testAll'),

  readChat: (instanceId, limit) => ipcRenderer.invoke('chat:read', { instanceId, limit }),
  sendChat: (payload) => ipcRenderer.invoke('chat:send', payload),
  broadcastChat: (payload) => ipcRenderer.invoke('chat:broadcast', payload),
  newChat: (instanceId) => ipcRenderer.invoke('chat:new', instanceId),
  clickChatButton: (instanceId, buttonText) => ipcRenderer.invoke('chat:click', { instanceId, buttonText }),
  screenshotInstance: (instanceId) => ipcRenderer.invoke('chat:screenshot', instanceId),
  liveFrameInstance: (instanceId, quality = 74) => ipcRenderer.invoke('chat:liveFrame', { instanceId, quality }),
  remoteInput: (instanceId, payload) => ipcRenderer.invoke('chat:remoteInput', { instanceId, payload }),
  pickUploadFiles: () => ipcRenderer.invoke('dialog:pickFiles'),
  pickUploadFolder: () => ipcRenderer.invoke('dialog:pickFolder'),
  uploadChatFiles: (payload) => ipcRenderer.invoke('chat:uploadFiles', payload),
  resolveDroppedFiles: (files) => {
    const out = [];
    for (const f of Array.from(files || [])) {
      try {
        const p = (webUtils && typeof webUtils.getPathForFile === 'function' ? webUtils.getPathForFile(f) : f.path) || '';
        if (p) out.push({ path: p, name: f.name || p.split(/[\\/]/).pop(), size: Number(f.size) || 0 });
      } catch {}
    }
    return out;
  },

  installAntigravity: () => ipcRenderer.invoke('mcp:installAntigravity'),
  listAiAgents: (forceRescan = false) => ipcRenderer.invoke('mcp:listAgents', forceRescan),
  connectAiAgent: (agentId) => ipcRenderer.invoke('mcp:connectAgent', agentId),
  disconnectAiAgent: (agentId) => ipcRenderer.invoke('mcp:disconnectAgent', agentId),
  connectAllAiAgents: () => ipcRenderer.invoke('mcp:connectAllAgents'),
  openAgentConfigPath: (targetPath) => ipcRenderer.invoke('mcp:openConfigPath', targetPath),
  copyText: (txt) => ipcRenderer.invoke('mcp:copyText', txt),
  readClipboard: () => ipcRenderer.invoke('mcp:readClipboard'),
});
