'use strict';
/**
 * Muse Cockpit — Chat & Multi-Instance Swarm Controller for Official Muse Desktop.
 * Sends messages, reads structured chat turns, clicks approval buttons, takes screenshots,
 * and broadcasts concurrent tasks across multiple running Official Muse Desktop windows.
 */
const fs = require('fs');
const http = require('http');
const path = require('path');
const { execFile } = require('child_process');
const { isCdpAlive, findPrimaryWebViewTarget, cdpCall, evalJs, captureScreenshotBase64 } = require('./cdp-client');

function fetchNativeBridgeFrame(cdpPort, fmt = 'jpeg', timeoutMs = 2200) {
  const bridgePort = Number(cdpPort) + 1000;
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port: bridgePort, path: `/frame?fmt=${fmt}`, timeout: timeoutMs, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch {
            resolve(null);
          }
        });
      }
    );
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

function execFileAsync(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { encoding: 'utf8', windowsHide: true, timeout: 12000, ...opts }, (err, stdout) => {
      if (err) return reject(err);
      resolve(String(stdout || ''));
    });
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const APPROVAL_BUTTON_RE = /^(allow|always allow|approve|confirm|accept|continue|proceed|yes|run|允许|始终允许|批准|确认|同意|继续|继续执行)$/i;
const IGNORE_BUTTON_RE = /^(send|send message|stop|stop generating|new chat|side chat|copy|retry|edit|share|发送|停止|停止生成|新聊天|新建|旁聊|复制|重试|编辑|分享|消息)$/i;

function extractPendingApprovalButtons(visibleButtons = []) {
  const hits = [];
  for (const raw of visibleButtons) {
    const s = String(raw || '').trim();
    if (!s || s.length > 32) continue;
    if (IGNORE_BUTTON_RE.test(s)) continue;
    if (
      APPROVAL_BUTTON_RE.test(s) ||
      /\b(allow once|always allow|approve|confirm action)\b/i.test(s) ||
      /(允许一次|允许本次|始终允许|批准执行|确认执行)/.test(s)
    ) {
      hits.push(s);
    }
  }
  return Array.from(new Set(hits));
}

class ChatController {
  constructor(instanceManager) {
    this.manager = instanceManager;
    this._asyncTasks = new Map();
    this._bgWatchers = new Map();
    this._lastPrompts = new Map();
    this._startSessionKeepAlive();
  }

  /**
   * Lightweight 75s background heartbeat so idle proxy tunnels & WebView2 sessions stay warm
   * and avoid 45-60s half-open WebSocket stalls after long idle periods.
   */
  _startSessionKeepAlive() {
    if (this._keepAliveTimer) return;
    this._keepAliveTimer = setInterval(async () => {
      try {
        const list = await this.manager.listInstances(false);
        const running = list.filter((x) => x.running);
        await Promise.all(
          running.map(async (inst) => {
            try {
              const target = await findPrimaryWebViewTarget(inst.cdpPort);
              if (!target || !target.webSocketDebuggerUrl || !String(target.url || '').includes('muse.ai')) return;
              await evalJs(
                target.webSocketDebuggerUrl,
                `(() => {
                  fetch('/api/session?vm_state=live', { credentials: 'include' }).catch(() => {});
                })()`,
                false,
                2500
              );
            } catch {}
          })
        );
      } catch {}
    }, 75000);
    if (this._keepAliveTimer && typeof this._keepAliveTimer.unref === 'function') {
      this._keepAliveTimer.unref();
    }
  }

  async _tryWakeIfStuckWarming(instanceId, wsUrl, conv, wakeState) {
    if (wakeState.woke || Date.now() - wakeState.startedAt < 3800) return false;
    const tail = String((conv && conv.rawTail) || '').slice(-180);
    if (!/(仍在发送中|正在预热|助手正在预热|Still sending|Warming up)/i.test(tail)) return false;
    wakeState.woke = true;
    try {
      const rec = this.manager.getInstanceRecord(instanceId);
      const bridge = await this.manager.getNativeBridgeStatus(rec.cdpPort);
      if (bridge && bridge.windowMode === 'hidden') {
        await this.manager.focusWindow(instanceId).catch(() => {});
        await sleep(350);
        await this.manager.setDesktopWindowVisible(instanceId, false).catch(() => {});
      }
      await evalJs(
        wsUrl,
        `(() => {
          const eh = window.endoHatch;
          if (eh) {
            eh.setAutomaticVmWakeAllowed?.(true);
            eh.setEngagement?.(true);
            eh.noteUserActivity?.();
            eh.warmUpChat?.();
          }
        })()`,
        false,
        2000
      ).catch(() => {});
      return true;
    } catch {
      return false;
    }
  }

  async _tryAutoRetryIfFailed(wsUrl, conv, retryState) {
    if (retryState.count >= 3 || Date.now() - retryState.lastAt < 2500) return false;
    const btns = (conv && conv.visibleButtons) || [];
    const hasRetryBtn = btns.some((b) => /^(重试|retry|try again|重新发送|resend)$/i.test(String(b || '').trim()));
    const tail = String((conv && conv.rawTail) || '').slice(-220);
    const hasFailedHint = /(未确认送达|发送失败|未能发送|failed to send|not delivered)/i.test(tail);
    if (!hasRetryBtn && !hasFailedHint) return false;

    const clicked = await evalJs(
      wsUrl,
      `(() => {
        const els = Array.from(document.querySelectorAll('button, [role="button"], a'));
        const hit = els.find(e => /^(重试|retry|try again|重新发送|resend)$/i.test((e.innerText || e.getAttribute('aria-label') || '').trim()));
        if (hit) { hit.click(); return true; }
        return false;
      })()`,
      false,
      2500
    ).catch(() => false);
    if (clicked) {
      retryState.count++;
      retryState.lastAt = Date.now();
      return true;
    }
    return false;
  }

  async _requireReadyDesktopTarget(instanceId) {
    const rec = this.manager.getInstanceRecord(instanceId);
    if (!(await isCdpAlive(rec.cdpPort))) {
      throw new Error(`窗口「${rec.name}」尚未打开，请先打开窗口。`);
    }
    const target = await findPrimaryWebViewTarget(rec.cdpPort);
    if (!target || !target.webSocketDebuggerUrl) {
      throw new Error(`窗口「${rec.name}」页面尚未加载完成，请稍候重试。`);
    }
    const url = String(target.url || '');
    if (url === 'about:blank' || !url.includes('muse.ai')) {
      throw new Error(`窗口「${rec.name}」当前尚未登录账号，请先完成账号登录。`);
    }
    // Silence web Notification API inside Muse Cockpit managed instances only (never affects standalone official Muse!)
    await evalJs(
      target.webSocketDebuggerUrl,
      `(() => {
        if (!window.__mcNotifSilenced) {
          window.__mcNotifSilenced = true;
          const NoopNotif = function() { return { close() {}, addEventListener() {}, removeEventListener() {} }; };
          NoopNotif.permission = 'denied';
          NoopNotif.requestPermission = () => Promise.resolve('denied');
          try { Object.defineProperty(window, 'Notification', { value: NoopNotif, configurable: true, writable: true }); } catch {}
        }
      })()`,
      false,
      2500
    ).catch(() => {});
    return { rec, wsUrl: target.webSocketDebuggerUrl };
  }

  async readConversation(instanceId, limit = 20) {
    const { wsUrl } = await this._requireReadyDesktopTarget(instanceId);
    const lastKnownPrompt = this._lastPrompts.get(instanceId) || '';
    const parsed = await evalJs(
      wsUrl,
      `(() => {
        const knownPrompt = ${JSON.stringify(lastKnownPrompt)};
        const mainEl = document.querySelector('main') || document.body;
        const rawText = (mainEl?.innerText || '').trim();
        const lines = rawText.split(/\\r?\\n/).map(s => s.trim()).filter(Boolean);

        const turns = [];
        let current = null;
        const stopSet = new Set([
          '消息', '用 Muse 制作视频', '试试看', '打开聊天和旁聊', '仍在发送中', '未确认送达', '重试', '更多',
          '留下心情', '回复', '复制回复', '更多选项', '返回主要聊天', '分享',
          '努力工作中', '正在工作', '浏览器。正在工作。', '停止任务',
          '打开浏览器', '打开预览', '控制浏览器', '已完成 · 任务已完成', '任务已完成',
          '空闲中', '助手空闲中', 'Muse空闲中', '正在预热', '助手正在预热', '正在回复', '回复确认'
        ]);
        const noiseLineRe = /^(仍在发送中|未确认送达|重试|更多|留下心情|回复|复制回复|更多选项|返回主要聊天|分享|努力工作中|正在工作|浏览器。正在工作。|停止任务|打开浏览器|打开预览|控制浏览器|任务已完成|空闲中|助手空闲中|Muse空闲中|正在预热|助手正在预热|正在回复|回复确认|思考中|\\d+\\s*条消息|Muse)$/;
        for (let i = 0; i < lines.length; i++) {
          const ln = lines[i];
          if (turns.length > 0 || current) {
            if (stopSet.has(ln) || noiseLineRe.test(ln)) continue;
            if (/^\\d{1,2}:\\d{2}$/.test(ln)) continue;
            if (ln === 'Muse' && i + 1 < lines.length && /^(已连接|未连接|连接中|空闲中|正在回复|正在预热|Connected|Disconnected|Connecting|Idle)/i.test(lines[i + 1])) {
              i++;
              continue;
            }
          }
          if (/^(助手消息[:：]|Assistant message[:：])/i.test(ln)) {
            if (current) turns.push({ role: current.role, text: current.text });
            current = { role: 'assistant', text: ln.replace(/^(助手消息[:：]|Assistant message[:：])\\s*/i, ''), niMode: false };
          } else if (/^(用户消息[:：]|User message[:：])/i.test(ln)) {
            if (current) turns.push({ role: current.role, text: current.text });
            current = { role: 'user', text: ln.replace(/^(用户消息[:：]|User message[:：])\\s*/i, ''), niMode: false };
          } else if (/^(你[:：]|You[:：])/i.test(ln)) {
            if (current) turns.push({ role: current.role, text: current.text });
            const inlineRest = ln.replace(/^(你[:：]|You[:：])\\s*/i, '');
            current = { role: 'user', text: inlineRest, niMode: true };
          } else if (current) {
            if (current.niMode && current.role === 'user' && current.text) {
              // In recent Chinese/English DOM bubbles, '你：' marks user turn while Muse's reply follows directly without '助手消息：'.
              const promptLines = knownPrompt ? knownPrompt.split(/\\r?\\n/).map(s => s.trim()).filter(Boolean) : [];
              const curLines = current.text.split(/\\r?\\n/);
              const matchesMultiPrompt = promptLines.length > 1 && curLines.length < promptLines.length && promptLines[curLines.length] === ln;
              if (matchesMultiPrompt) {
                current.text += '\\n' + ln;
              } else {
                turns.push({ role: 'user', text: current.text });
                current = { role: 'assistant', text: ln, niMode: true };
              }
            } else {
              current.text += (current.text ? '\\n' : '') + ln;
            }
          }
        }
        if (current) turns.push({ role: current.role, text: current.text });

        const buttons = Array.from(document.querySelectorAll('button'))
          .filter(b => b.getAttribute('role') !== 'tab' && !b.closest('[role="tablist"]'))
          .map(b => (b.innerText || b.getAttribute('aria-label') || '').trim())
          .filter(s => s && s.length <= 50);

        return {
          turns,
          rawTail: lines.slice(-60).join('\\n'),
          visibleButtons: Array.from(new Set(buttons)).slice(0, 35)
        };
      })()`
    );

    const allTurns = (parsed && parsed.turns) || [];
    const visibleButtons = (parsed && parsed.visibleButtons) || [];
    return {
      id: instanceId,
      turnCount: allTurns.length,
      messages: limit > 0 ? allTurns.slice(-limit) : allTurns,
      rawTail: (parsed && parsed.rawTail) || '',
      visibleButtons,
      pendingApprovalButtons: extractPendingApprovalButtons(visibleButtons),
    };
  }

  _normalizePromptText(s) {
    return String(s || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .join('\n');
  }

  _countPromptOccurrences(messages, cleanMsg) {
    const norm = this._normalizePromptText(cleanMsg);
    if (!norm || !Array.isArray(messages)) return 0;
    return messages.filter((m) => m.role === 'user' && this._normalizePromptText(m.text) === norm).length;
  }

  _extractReplyDelta(conv, beforeCount, beforeRaw, cleanMsg, beforePromptHits = -1) {
    let candidate = '';
    const msgs = (conv && conv.messages) || [];
    const norm = this._normalizePromptText(cleanMsg);

    if (norm) {
      let currentHits = 0;
      let lastPromptIdx = -1;
      for (let i = 0; i < msgs.length; i++) {
        if (msgs[i].role === 'user' && this._normalizePromptText(msgs[i].text) === norm) {
          currentHits++;
          lastPromptIdx = i;
        }
      }
      if (lastPromptIdx !== -1 && (beforePromptHits < 0 || currentHits > beforePromptHits)) {
        const afterTurns = msgs.slice(lastPromptIdx + 1);
        const asst = afterTurns.filter((t) => t.role === 'assistant' && t.text).map((t) => t.text);
        if (asst.length) {
          return asst.join('\n\n').trim();
        }
        return '';
      }
      if (beforePromptHits >= 0 && currentHits <= beforePromptHits) {
        return '';
      }
    }

    if (msgs.length > beforeCount) {
      const newTurns = msgs.slice(beforeCount);
      const asst = newTurns.filter((t) => t.role === 'assistant' && t.text).map((t) => t.text);
      if (asst.length) {
        candidate = asst.join('\n\n').trim();
      }
    }
    return candidate;
  }

  async _probeGenerating(wsUrl) {
    const genState = await evalJs(
      wsUrl,
      `(() => {
        const stopBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find(b => {
          if (b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
          const r = b.getBoundingClientRect();
          if (r.width < 8 || r.height < 8) return false;
          const al = (b.getAttribute('aria-label') || b.title || b.innerText || '').trim().toLowerCase();
          return al === 'stop' || al === '停止' || al === '停止任务' || al === 'stop task' ||
            al.includes('stop generating') || al.includes('停止生成');
        });
        if (stopBtn) {
          return { isGenerating: true, phase: 'stop_button_active' };
        }

        const txt = (document.body?.innerText || '');
        const tail = txt.slice(-260);
        if (/(已暂停\\s*[·•]\\s*你可以控制浏览器|全由你掌控|Paused\\s*[·•]\\s*You can control)/i.test(txt)) {
          return { isGenerating: false, phase: 'browser_paused' };
        }

        // Detect active built-in remote browser task execution (e.g., navigating/typing inside browser panel before '任务已完成')
        const btns = Array.from(document.querySelectorAll('button, [role="button"]'))
          .map(b => (b.innerText || b.getAttribute('aria-label') || '').trim())
          .filter(Boolean);
        const hasLiveBrowserSessionBtn = btns.some(s => s === '打开浏览器会话' || s === '打开浏览器');
        const hasPreviewFinishedBtn = btns.some(s => s === '打开浏览器预览' || s === '打开预览');
        if (hasLiveBrowserSessionBtn && !hasPreviewFinishedBtn) {
          return { isGenerating: true, phase: 'browser_working' };
        }

        if (/(仍在发送中|正在预热|助手正在预热|努力工作中|正在工作|浏览器。正在工作。|停止任务|Warming up|Still sending|Working hard)/i.test(tail)) {
          return { isGenerating: true, phase: 'warming_or_sending' };
        }
        if (/(空闲中|Muse空闲中|助手空闲中|\\bIdle\\b)/i.test(tail)) {
          return { isGenerating: false, phase: 'idle' };
        }
        if (/(正在回复|思考中|工作中|\\bReplying\\b|\\bThinking\\b|\\bWorking\\b)/i.test(tail)) {
          return { isGenerating: true, phase: 'generating' };
        }
        return { isGenerating: false, phase: 'settled' };
      })()`
    ).catch(() => ({ isGenerating: false }));
    return Boolean(genState && genState.isGenerating);
  }

  _startAsyncTaskWatcher(instanceId) {
    if (this._bgWatchers.has(instanceId)) return;
    const loop = (async () => {
      let stableTicks = 0;
      let approvalTicks = 0;
      let lastCandidate = '';
      const retryState = { count: 0, lastAt: 0 };
      const wakeState = { woke: false, startedAt: Date.now() };
      const deadline = Date.now() + 600000;
      while (Date.now() < deadline) {
        const task = this._asyncTasks.get(instanceId);
        if (!task || task.completedEvent) break;
        await sleep(500);
        try {
          const { wsUrl } = await this._requireReadyDesktopTarget(instanceId);
          const isGenerating = await this._probeGenerating(wsUrl);
          const conv = await this.readConversation(instanceId, 0);
          await this._tryWakeIfStuckWarming(instanceId, wsUrl, conv, wakeState);
          if (await this._tryAutoRetryIfFailed(wsUrl, conv, retryState)) {
            await sleep(450);
            continue;
          }
          const candidate = this._extractReplyDelta(conv, task.beforeCount, task.beforeRaw, task.prompt, task.beforePromptHits);
          const approvals = conv.pendingApprovalButtons || [];

          if (!isGenerating && approvals.length > 0) {
            approvalTicks++;
            if (approvalTicks >= 2) {
              const ev = {
                event: 'approval_required',
                id: instanceId,
                requiresAction: true,
                pendingButtons: approvals,
                partialReply: candidate || lastCandidate,
                elapsedSec: Number(((Date.now() - task.startedAt) / 1000).toFixed(1)),
                ts: new Date().toISOString(),
              };
              task.completedEvent = ev;
              if (!task.emittedToGateway) {
                task.emittedToGateway = true;
                this.manager.emit('mcp_task_event', ev);
              }
              break;
            }
          } else {
            approvalTicks = 0;
          }

          if (candidate && (!isGenerating || stableTicks >= 90)) {
            if (candidate === lastCandidate) {
              stableTicks++;
              if (stableTicks >= (isGenerating ? 90 : 2)) {
                const ev = {
                  event: 'task_completed',
                  id: instanceId,
                  requiresAction: false,
                  reply: candidate,
                  elapsedSec: Number(((Date.now() - task.startedAt) / 1000).toFixed(1)),
                  ts: new Date().toISOString(),
                };
                task.completedEvent = ev;
                if (!task.emittedToGateway) {
                  task.emittedToGateway = true;
                  this.manager.emit('mcp_task_event', ev);
                }
                break;
              }
            } else {
              lastCandidate = candidate;
              stableTicks = 0;
            }
          } else {
            if (candidate) {
              if (candidate === lastCandidate) stableTicks++;
              else {
                lastCandidate = candidate;
                stableTicks = 0;
              }
            } else {
              stableTicks = 0;
            }
          }
        } catch {
          break;
        }
      }
    })().finally(() => {
      this._bgWatchers.delete(instanceId);
    });
    this._bgWatchers.set(instanceId, loop);
  }

  async sendMessage(instanceId, message, { waitForReply = true, timeoutSec = 120 } = {}) {
    const cleanMsg = String(message || '').trim();
    if (!cleanMsg) throw new Error('Message text cannot be empty');
    this._lastPrompts.set(instanceId, cleanMsg);

    const { wsUrl } = await this._requireReadyDesktopTarget(instanceId);

    const findComposerExpr = `(() => {
      const cands = Array.from(document.querySelectorAll('textarea, [contenteditable="true"][role="textbox"], [contenteditable="true"]'))
        .filter(e => {
          if (e.disabled || e.readOnly) return false;
          const st = getComputedStyle(e);
          if (st.visibility === 'hidden' || st.display === 'none' || st.opacity === '0') return false;
          const r = e.getBoundingClientRect();
          return r.width >= 40 && r.height >= 12;
        });
      return cands.find(e => /消息|message|chat|ask|reply/i.test((e.getAttribute('aria-label') || '') + ' ' + (e.getAttribute('placeholder') || '')))
        || cands.sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom)[0]
        || null;
    })()`;

    // Wait up to 8s if fresh cold-launched WebView2 is still mounting the chat composer
    for (let w = 0; w < 16; w++) {
      const hasComp = await evalJs(wsUrl, `!!(${findComposerExpr})`).catch(() => false);
      if (hasComp) break;
      await sleep(350);
    }
    // If currently inside a side-chat sub-view, return to main chat cleanly; do not arbitrarily open new side chats on transient VM wakeups
    let before = await this.readConversation(instanceId, 0);
    if ((before.visibleButtons || []).some((b) => String(b || '').includes('返回主要聊天'))) {
      await this.clickButton(instanceId, '返回主要聊天').catch(() => {});
      await sleep(400);
      before = await this.readConversation(instanceId, 0);
    }
    const beforeCount = before.messages.length;
    const beforeRaw = before.rawTail;
    const beforePromptHits = this._countPromptOccurrences(before.messages, cleanMsg);

    // Step 1: Unlock any remote-browser <CANVAS> focus, signal user engagement so background VM wakes immediately, and focus composer
    const prep = await evalJs(
      wsUrl,
      `(() => {
        try {
          if (window.endoHatch) {
            if (typeof window.endoHatch.setAutomaticVmWakeAllowed === 'function') window.endoHatch.setAutomaticVmWakeAllowed(true);
            if (typeof window.endoHatch.setEngagement === 'function') window.endoHatch.setEngagement(true);
            if (typeof window.endoHatch.noteUserActivity === 'function') window.endoHatch.noteUserActivity();
            if (typeof window.endoHatch.warmUpChat === 'function') window.endoHatch.warmUpChat();
          }
        } catch {}
        const el = ${findComposerExpr};
        if (!el) return { ok: false, error: 'Chat composer not found inside Muse Desktop window' };
        if (document.activeElement && document.activeElement !== el && typeof document.activeElement.blur === 'function') {
          try { document.activeElement.blur(); } catch {}
        }
        el.click();
        el.focus();
        if (el.tagName === 'TEXTAREA') {
          const hasDraft = Boolean(el.value && el.value.length > 0);
          if (hasDraft) el.select();
          return { ok: true, kind: 'textarea', hasDraft };
        }
        const sel = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
        const hasDraft = Boolean((el.innerText || '').trim().length > 0);
        return { ok: true, kind: 'contenteditable', hasDraft };
      })()`
    );

    if (!prep || !prep.ok) {
      return { ok: false, sent: false, id: instanceId, ...(prep || {}) };
    }

    if (prep.hasDraft) {
      await cdpCall(wsUrl, 'Input.dispatchKeyEvent', {
        type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8,
      }, 3000);
      await cdpCall(wsUrl, 'Input.dispatchKeyEvent', {
        type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8,
      }, 3000);
      await sleep(70);
    }

    // Step 2: Inject prompt via native Chromium CDP Input.insertText, then verify & fallback to React 19 prototype value setter if unfocused
    await cdpCall(wsUrl, 'Input.insertText', { text: cleanMsg }, 5000).catch(() => {});
    await sleep(80);

    const writeVerify = await evalJs(
      wsUrl,
      `(() => {
        const expected = ${JSON.stringify(cleanMsg)};
        const el = ${findComposerExpr};
        if (!el) return { ok: false, written: false };
        const readVal = () => String((el.tagName === 'TEXTAREA' ? el.value : el.innerText) || '').trim();
        if (readVal().length > 0) return { ok: true, written: true, method: 'cdp_insertText' };

        // Fallback when OS focus or embedded <CANVAS> prevented Input.insertText from landing in composer
        el.focus();
        if (el.tagName === 'TEXTAREA') {
          const protoSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
          if (protoSetter) protoSetter.call(el, expected);
          else el.value = expected;
          el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: expected }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
          try { document.execCommand('insertText', false, expected); } catch {}
          if (!readVal()) {
            el.textContent = expected;
            el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: expected }));
          }
        }
        return { ok: readVal().length > 0, written: readVal().length > 0, method: 'react_setter_fallback' };
      })()`,
      false,
      3000
    ).catch(() => ({ ok: false, written: false }));

    if (!writeVerify || !writeVerify.written) {
      return {
        ok: false,
        sent: false,
        id: instanceId,
        error: '无法向 Muse 聊天输入框写入文本，请确认窗口已加载完成',
      };
    }
    await sleep(60);

    // Step 3: Click Send button or dispatch native CDP Enter keystroke
    const findSendBtnExpr = `Array.from(document.querySelectorAll('button, [role="button"]')).find(b => {
      if (b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
      const r = b.getBoundingClientRect();
      if (r.width < 10 || r.height < 10) return false;
      const al = (b.getAttribute('aria-label') || b.title || b.innerText || '').trim().toLowerCase();
      return al === 'send' || al === '发送' || al.includes('send message') || al.includes('发送消息') || al === 'submit';
    })`;

    const sent = await evalJs(
      wsUrl,
      `(() => {
        const el = ${findComposerExpr};
        if (el) el.focus();
        const sendBtn = ${findSendBtnExpr};
        if (sendBtn) {
          sendBtn.click();
          return { ok: true, method: 'send_button' };
        }
        return { ok: true, method: 'need_cdp_enter' };
      })()`
    );

    if (sent && sent.method === 'need_cdp_enter') {
      await cdpCall(wsUrl, 'Input.dispatchKeyEvent', {
        type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r',
      }, 3000);
      await cdpCall(wsUrl, 'Input.dispatchKeyEvent', {
        type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
      }, 3000);
    }

    // Step 4: Fast 120ms delivery verification — ensure composer draft was actually consumed & cleared!
    await sleep(120);
    let hasResidualDraft = await evalJs(
      wsUrl,
      `(() => {
        const el = ${findComposerExpr};
        if (!el) return false;
        const val = (el.tagName === 'TEXTAREA' ? el.value : el.innerText) || '';
        return Boolean(val.trim());
      })()`,
      false,
      2000
    ).catch(() => false);

    if (hasResidualDraft) {
      await sleep(320);
      const stillHasDraft = await evalJs(
        wsUrl,
        `(() => {
          const el = ${findComposerExpr};
          if (!el) return false;
          const val = (el.tagName === 'TEXTAREA' ? el.value : el.innerText) || '';
          if (!val.trim()) return false;
          if (document.activeElement && document.activeElement !== el && typeof document.activeElement.blur === 'function') {
            try { document.activeElement.blur(); } catch {}
          }
          el.focus();
          const btn = ${findSendBtnExpr};
          if (btn) { btn.click(); return false; }
          return true;
        })()`,
        false,
        2500
      ).catch(() => false);
      if (stillHasDraft) {
        await cdpCall(wsUrl, 'Input.dispatchKeyEvent', {
          type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r',
        }, 3000).catch(() => {});
        await cdpCall(wsUrl, 'Input.dispatchKeyEvent', {
          type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
        }, 3000).catch(() => {});
      }
      await sleep(220);
      hasResidualDraft = await evalJs(
        wsUrl,
        `(() => {
          const el = ${findComposerExpr};
          if (!el) return false;
          const val = (el.tagName === 'TEXTAREA' ? el.value : el.innerText) || '';
          return Boolean(val.trim());
        })()`,
        false,
        2000
      ).catch(() => false);
      if (hasResidualDraft) {
        return {
          ok: false,
          sent: false,
          id: instanceId,
          error: '消息已填入输入框但未能触发提交（可能当前会话处于只读或断连状态）',
        };
      }
    }

    if (!waitForReply) {
      this._asyncTasks.set(instanceId, {
        beforeCount,
        beforeRaw,
        beforePromptHits,
        prompt: cleanMsg,
        startedAt: Date.now(),
        completedEvent: null,
      });
      this._startAsyncTaskWatcher(instanceId);
      return {
        ok: true,
        id: instanceId,
        sent: true,
        waited: false,
        status: 'dispatched_async',
        hint: '任务已异步下发给 Muse 执行，调用 muse_wait_events 可在任务完成或弹出确认按钮时秒级自动唤醒并获取结果（无需轮询）。',
      };
    }

    const startTs = Date.now();
    const deadline = startTs + timeoutSec * 1000;
    let lastCandidate = '';
    let stableTicks = 0;
    let approvalTicks = 0;
    const retryState = { count: 0, lastAt: 0 };
    const wakeState = { woke: false, startedAt: startTs };

    while (Date.now() < deadline) {
      await sleep(380);
      const isGenerating = await this._probeGenerating(wsUrl);
      const conv = await this.readConversation(instanceId, 0);
      await this._tryWakeIfStuckWarming(instanceId, wsUrl, conv, wakeState);

      // Auto-click '重试 / Retry' immediately if an idle VM reconnection popped a delivery retry button!
      if (await this._tryAutoRetryIfFailed(wsUrl, conv, retryState)) {
        await sleep(350);
        continue;
      }

      const candidate = this._extractReplyDelta(conv, beforeCount, beforeRaw, cleanMsg, beforePromptHits);
      const approvals = conv.pendingApprovalButtons || [];

      // Immediate approval wake-up: do not stall until timeout if Muse paused waiting for user/AI approval!
      if (!isGenerating && approvals.length > 0) {
        approvalTicks++;
        if (approvalTicks >= 2) {
          const out = {
            ok: true,
            id: instanceId,
            status: 'approval_required',
            requiresAction: true,
            pendingButtons: approvals,
            partialReply: candidate || lastCandidate,
            elapsedSec: Number(((Date.now() - startTs) / 1000).toFixed(1)),
          };
          this.manager.emit('mcp_task_event', { event: 'approval_required', ...out, ts: new Date().toISOString() });
          return out;
        }
      } else {
        approvalTicks = 0;
      }

      if (candidate && (!isGenerating || stableTicks >= 110)) {
        if (candidate === lastCandidate) {
          stableTicks++;
          if (stableTicks >= (isGenerating ? 110 : 2)) {
            const out = {
              ok: true,
              id: instanceId,
              status: 'completed',
              reply: candidate,
              elapsedSec: Number(((Date.now() - startTs) / 1000).toFixed(1)),
            };
            this.manager.emit('mcp_task_event', { event: 'task_completed', ...out, ts: new Date().toISOString() });
            return out;
          }
        } else {
          lastCandidate = candidate;
          stableTicks = 0;
        }
      } else {
        if (candidate) {
          if (candidate === lastCandidate) stableTicks++;
          else {
            lastCandidate = candidate;
            stableTicks = 0;
          }
        } else {
          stableTicks = 0;
        }
      }
    }

    return {
      ok: Boolean(lastCandidate),
      id: instanceId,
      status: lastCandidate ? 'partial_timeout' : 'timeout',
      timedOut: true,
      partialReply: lastCandidate,
      elapsedSec: Number(((Date.now() - startTs) / 1000).toFixed(1)),
    };
  }

  /**
   * Zero-LLM-Polling Multi-Instance Event Waiter (`muse_wait_events`).
   * Wakes up the controlling AI immediately when `any` (or `all`) target Muse instances finish their task
   * or pause on an interactive approval prompt (`Allow` / `Confirm` / `Approve`).
   */
  async waitEvents({ instanceIds = null, mode = 'any', timeoutSec = 180 } = {}) {
    let targets = Array.isArray(instanceIds) && instanceIds.length ? instanceIds : null;
    if (!targets) {
      if (this._asyncTasks.size > 0) {
        targets = Array.from(this._asyncTasks.keys());
      } else {
        const all = await this.manager.listInstances(false);
        targets = all.filter((x) => x.running).map((x) => x.id);
      }
    }
    if (!targets.length) {
      return { ok: false, error: '当前没有正在运行的 Muse 实例可供监听' };
    }

    const startTs = Date.now();
    const deadline = startTs + Math.max(5, Number(timeoutSec) || 180) * 1000;
    const trackers = new Map();

    for (const id of targets) {
      const existing = this._asyncTasks.get(id);
      if (existing && existing.completedEvent) {
        trackers.set(id, { done: true, result: existing.completedEvent });
        this._asyncTasks.delete(id);
        continue;
      }
      if (existing) {
        trackers.set(id, {
          done: false,
          beforeCount: existing.beforeCount,
          beforeRaw: existing.beforeRaw,
          beforePromptHits: typeof existing.beforePromptHits === 'number' ? existing.beforePromptHits : -1,
          prompt: existing.prompt,
          startedAt: existing.startedAt,
          lastCandidate: '',
          stableTicks: 0,
          approvalTicks: 0,
        });
      } else {
        const conv = await this.readConversation(id, 0).catch(() => ({ messages: [], rawTail: '' }));
        const latestAsst = [...(conv.messages || [])].reverse().find((m) => m.role === 'assistant');
        trackers.set(id, {
          done: false,
          beforeCount: Math.max(0, (conv.messages || []).length - 1),
          beforeRaw: '',
          prompt: '',
          startedAt: startTs,
          initialAssistantText: latestAsst ? latestAsst.text : '',
          sawGenerating: false,
          lastCandidate: '',
          stableTicks: 0,
          approvalTicks: 0,
        });
      }
    }

    const checkFinishedCondition = () => {
      const completedList = [];
      for (const [, tr] of trackers) {
        if (tr.done && tr.result) completedList.push(tr.result);
      }
      if (mode === 'all') {
        return completedList.length >= trackers.size ? completedList : null;
      }
      return completedList.length > 0 ? completedList : null;
    };

    const immediate = checkFinishedCondition();
    if (immediate) {
      return {
        ok: true,
        mode,
        wokeImmediately: true,
        events: immediate,
        elapsedSec: 0,
      };
    }

    while (Date.now() < deadline) {
      await sleep(1100);
      await Promise.all(
        targets.map(async (id) => {
          const tr = trackers.get(id);
          if (!tr || tr.done) return;

          const asyncRec = this._asyncTasks.get(id);
          if (asyncRec && asyncRec.completedEvent) {
            tr.done = true;
            tr.result = asyncRec.completedEvent;
            this._asyncTasks.delete(id);
            return;
          }

          try {
            const { wsUrl } = await this._requireReadyDesktopTarget(id);
            const isGenerating = await this._probeGenerating(wsUrl);
            if (isGenerating) tr.sawGenerating = true;
            const conv = await this.readConversation(id, 0);
            const approvals = conv.pendingApprovalButtons || [];

            let candidate = this._extractReplyDelta(conv, tr.beforeCount, tr.beforeRaw, tr.prompt, typeof tr.beforePromptHits === 'number' ? tr.beforePromptHits : -1);
            if (!candidate && !tr.prompt && conv.messages.length) {
              const lastAsst = [...conv.messages].reverse().find((m) => m.role === 'assistant');
              if (lastAsst && lastAsst.text && (tr.sawGenerating || lastAsst.text !== tr.initialAssistantText)) {
                candidate = lastAsst.text;
              }
            }

            if (!isGenerating && approvals.length > 0) {
              tr.approvalTicks++;
              if (tr.approvalTicks >= 2) {
                tr.done = true;
                tr.result = {
                  event: 'approval_required',
                  id,
                  requiresAction: true,
                  pendingButtons: approvals,
                  partialReply: candidate || tr.lastCandidate,
                  elapsedSec: Number(((Date.now() - tr.startedAt) / 1000).toFixed(1)),
                };
                if (!asyncRec || !asyncRec.emittedToGateway) {
                  if (asyncRec) asyncRec.emittedToGateway = true;
                  this.manager.emit('mcp_task_event', { ...tr.result, ts: new Date().toISOString() });
                }
                this._asyncTasks.delete(id);
                return;
              }
            } else {
              tr.approvalTicks = 0;
            }

            if (candidate && (!isGenerating || tr.stableTicks >= 40)) {
              if (candidate === tr.lastCandidate) {
                tr.stableTicks++;
                if (tr.stableTicks >= (isGenerating ? 40 : 2)) {
                  tr.done = true;
                  tr.result = {
                    event: 'task_completed',
                    id,
                    requiresAction: false,
                    reply: candidate,
                    elapsedSec: Number(((Date.now() - tr.startedAt) / 1000).toFixed(1)),
                  };
                  if (!asyncRec || !asyncRec.emittedToGateway) {
                    if (asyncRec) asyncRec.emittedToGateway = true;
                    this.manager.emit('mcp_task_event', { ...tr.result, ts: new Date().toISOString() });
                  }
                  this._asyncTasks.delete(id);
                }
              } else {
                tr.lastCandidate = candidate;
                tr.stableTicks = 0;
              }
            } else {
              if (candidate) {
                if (candidate === tr.lastCandidate) tr.stableTicks++;
                else {
                  tr.lastCandidate = candidate;
                  tr.stableTicks = 0;
                }
              } else {
                tr.stableTicks = 0;
              }
            }
          } catch (err) {
            tr.lastError = err.message;
          }
        })
      );

      const hit = checkFinishedCondition();
      if (hit) {
        return {
          ok: true,
          mode,
          events: hit,
          pendingInstanceIds: targets.filter((id) => !trackers.get(id)?.done),
          elapsedSec: Number(((Date.now() - startTs) / 1000).toFixed(1)),
        };
      }
    }

    const partialEvents = [];
    for (const [id, tr] of trackers) {
      if (tr.done && tr.result) partialEvents.push(tr.result);
      else partialEvents.push({ event: 'still_running', id, partialReply: tr.lastCandidate || '' });
    }
    return {
      ok: partialEvents.some((e) => e.event !== 'still_running'),
      timedOut: true,
      mode,
      events: partialEvents,
      elapsedSec: Number(((Date.now() - startTs) / 1000).toFixed(1)),
    };
  }

  async broadcastMessage(message, { instanceIds = null, waitForReply = true, timeoutSec = 120 } = {}) {
    let targets = instanceIds;
    if (!targets || !targets.length) {
      const all = await this.manager.listInstances(false);
      targets = all.filter((x) => x.running).map((x) => x.id);
    }
    if (!targets.length) {
      return { ok: false, error: 'No running Muse Desktop instances available' };
    }

    const pairs = await Promise.all(
      targets.map(async (iid) => {
        try {
          const res = await this.sendMessage(iid, message, { waitForReply, timeoutSec });
          return [iid, res];
        } catch (err) {
          return [iid, { ok: false, id: iid, error: err.message }];
        }
      })
    );
    return {
      ok: true,
      targets,
      results: Object.fromEntries(pairs),
    };
  }

  /**
   * Prepare local files (or folders, auto-zipped cleanly via built-in tar.exe) for upload to Muse.
   */
  async _prepareUploadPaths(rawPaths) {
    const list = Array.isArray(rawPaths) ? rawPaths : (rawPaths ? [rawPaths] : []);
    const cleaned = list.map((p) => String(p || '').trim()).filter(Boolean);
    if (!cleaned.length) {
      throw new Error('请至少选择一个要上传的本地文件');
    }

    const tmpRoot = path.join(this.manager.tmpDir || path.join(process.env.TEMP || '.', 'muse-cockpit-tmp'), 'uploads');
    fs.mkdirSync(tmpRoot, { recursive: true });

    const resolvedPaths = [];
    const filesMeta = [];

    for (const raw of cleaned) {
      const abs = path.resolve(raw);
      if (!fs.existsSync(abs)) {
        throw new Error(`找不到本地文件或目录: ${abs}`);
      }
      const st = fs.statSync(abs);
      if (st.isDirectory()) {
        const baseName = path.basename(abs) || 'folder';
        const safeName = baseName.replace(/[^\w.\-\u4e00-\u9fa5]/g, '_');
        const zipPath = path.join(tmpRoot, `${safeName}-${Date.now().toString(36)}.zip`);
        const sysTar = path.join(process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows', 'System32', 'tar.exe');
        await execFileAsync(
          fs.existsSync(sysTar) ? sysTar : 'tar.exe',
          [
            '-a', '-c', '-f', zipPath,
            '--exclude=node_modules',
            '--exclude=.git',
            '--exclude=dist',
            '-C', path.dirname(abs),
            baseName,
          ],
          { timeout: 60000 }
        );
        const zst = fs.statSync(zipPath);
        resolvedPaths.push(zipPath);
        filesMeta.push({
          name: path.basename(zipPath),
          originalPath: abs,
          uploadPath: zipPath,
          bytes: zst.size,
          zippedFromDirectory: true,
        });
      } else {
        resolvedPaths.push(abs);
        filesMeta.push({
          name: path.basename(abs),
          originalPath: abs,
          uploadPath: abs,
          bytes: st.size,
          zippedFromDirectory: false,
        });
      }
    }

    return { resolvedPaths, filesMeta };
  }

  /**
   * Upload one or multiple local files (or folders) directly into a Muse Desktop instance
   * via privileged Chromium CDP `DOM.setFileInputFiles`, optionally attaching a message & awaiting reply.
   */
  async uploadFiles(
    instanceId,
    filePaths,
    { message = '', waitForReply = true, timeoutSec = 120, autoSend = true, _prepared = null } = {}
  ) {
    const prepFiles = _prepared || (await this._prepareUploadPaths(filePaths));
    const { resolvedPaths, filesMeta } = prepFiles;
    const cleanMsg = String(message || '').trim();
    if (cleanMsg) {
      this._lastPrompts.set(instanceId, cleanMsg);
    }

    const { wsUrl } = await this._requireReadyDesktopTarget(instanceId);

    const findComposerExpr = `(() => {
      const cands = Array.from(document.querySelectorAll('textarea, [contenteditable="true"][role="textbox"], [contenteditable="true"]'))
        .filter(e => {
          if (e.disabled || e.readOnly) return false;
          const st = getComputedStyle(e);
          if (st.visibility === 'hidden' || st.display === 'none' || st.opacity === '0') return false;
          const r = e.getBoundingClientRect();
          return r.width >= 40 && r.height >= 12;
        });
      return cands.find(e => /消息|message|chat|ask|reply/i.test((e.getAttribute('aria-label') || '') + ' ' + (e.getAttribute('placeholder') || '')))
        || cands.sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom)[0]
        || null;
    })()`;

    // Return from side-chat sub-view if needed
    let before = await this.readConversation(instanceId, 0);
    if ((before.visibleButtons || []).some((b) => String(b || '').includes('返回主要聊天'))) {
      await this.clickButton(instanceId, '返回主要聊天').catch(() => {});
      await sleep(350);
      before = await this.readConversation(instanceId, 0);
    }
    const beforeCount = before.messages.length;
    const beforeRaw = before.rawTail;
    const beforePromptHits = cleanMsg ? this._countPromptOccurrences(before.messages, cleanMsg) : -1;

    // Step 1: Signal user engagement for instant VM wake, locate <input type="file">, and inject local files via CDP DOM.setFileInputFiles
    await evalJs(
      wsUrl,
      `(() => {
        try {
          if (window.endoHatch) {
            if (typeof window.endoHatch.setAutomaticVmWakeAllowed === 'function') window.endoHatch.setAutomaticVmWakeAllowed(true);
            if (typeof window.endoHatch.setEngagement === 'function') window.endoHatch.setEngagement(true);
            if (typeof window.endoHatch.noteUserActivity === 'function') window.endoHatch.noteUserActivity();
            if (typeof window.endoHatch.warmUpChat === 'function') window.endoHatch.warmUpChat();
          }
        } catch {}
      })()`,
      false,
      2000
    ).catch(() => {});
    await cdpCall(wsUrl, 'DOM.enable', {}, 3000).catch(() => {});
    const evalInput = await cdpCall(
      wsUrl,
      'Runtime.evaluate',
      {
        expression: `(() => {
          const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
          return inputs.find(i => i.multiple) || inputs[inputs.length - 1] || null;
        })()`,
        objectGroup: 'mc_upload',
      },
      4000
    );
    const objectId = evalInput && evalInput.result && evalInput.result.objectId;
    if (!objectId) {
      throw new Error('未在当前 Muse 窗口内找到文件上传控件，请确认账号已登录进入对话页');
    }

    await cdpCall(
      wsUrl,
      'DOM.setFileInputFiles',
      {
        objectId,
        files: resolvedPaths,
      },
      10000
    );

    // Step 2: If accompanying message text was provided, fill it into the real chat composer
    if (cleanMsg) {
      await sleep(140);
      await evalJs(
        wsUrl,
        `(() => {
          const el = ${findComposerExpr};
          if (!el) return false;
          if (document.activeElement && document.activeElement !== el && typeof document.activeElement.blur === 'function') {
            try { document.activeElement.blur(); } catch {}
          }
          el.click();
          el.focus();
          return true;
        })()`,
        false,
        2500
      ).catch(() => {});

      await cdpCall(wsUrl, 'Input.insertText', { text: cleanMsg }, 5000).catch(() => {});
      await sleep(80);
      await evalJs(
        wsUrl,
        `(() => {
          const expected = ${JSON.stringify(cleanMsg)};
          const el = ${findComposerExpr};
          if (!el) return false;
          const cur = String((el.tagName === 'TEXTAREA' ? el.value : el.innerText) || '').trim();
          if (cur.length > 0) return true;
          el.focus();
          if (el.tagName === 'TEXTAREA') {
            const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
            if (setter) setter.call(el, expected);
            else el.value = expected;
            el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: expected }));
          } else {
            try { document.execCommand('insertText', false, expected); } catch {}
          }
          return true;
        })()`,
        false,
        2500
      ).catch(() => {});
    }

    if (autoSend === false) {
      return {
        ok: true,
        id: instanceId,
        stagedOnly: true,
        files: filesMeta,
        hint: '文件已挂载至 Muse 聊天输入栏，可在窗口内确认后手动发送。',
      };
    }

    // Step 3: Wait up to 25s for Muse frontend to finish staging/pre-uploading attachment(s) & enable the Send button
    const stageDeadline = Date.now() + 25000;
    let sendClicked = false;
    while (Date.now() < stageDeadline) {
      await sleep(220);
      const tryClick = await evalJs(
        wsUrl,
        `(() => {
          const btns = Array.from(document.querySelectorAll('button, [role="button"]'));
          const hasRemoveChip = btns.some(b => /移除附件|移除|删除附件|remove attachment|remove file/i.test((b.getAttribute('aria-label') || b.title || b.innerText || '').trim()));
          const sendBtn = btns.find(b => {
            if (b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
            const r = b.getBoundingClientRect();
            if (r.width < 10 || r.height < 10) return false;
            const al = (b.getAttribute('aria-label') || b.title || b.innerText || '').trim().toLowerCase();
            return al === 'send' || al === '发送' || al.includes('send message') || al.includes('发送消息') || al === 'submit';
          });
          if (sendBtn) {
            sendBtn.click();
            return { clicked: true, hasRemoveChip };
          }
          return { clicked: false, hasRemoveChip };
        })()`,
        false,
        2500
      ).catch(() => ({ clicked: false }));

      if (tryClick && tryClick.clicked) {
        sendClicked = true;
        break;
      }
    }

    if (!sendClicked) {
      // Fallback Enter dispatch
      await cdpCall(wsUrl, 'Input.dispatchKeyEvent', {
        type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r',
      }, 3000).catch(() => {});
      await cdpCall(wsUrl, 'Input.dispatchKeyEvent', {
        type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
      }, 3000).catch(() => {});
    }

    if (!waitForReply) {
      this._asyncTasks.set(instanceId, {
        beforeCount,
        beforeRaw,
        beforePromptHits,
        prompt: cleanMsg,
        startedAt: Date.now(),
        completedEvent: null,
      });
      this._startAsyncTaskWatcher(instanceId);
      return {
        ok: true,
        id: instanceId,
        sent: true,
        waited: false,
        status: 'dispatched_async',
        files: filesMeta,
        hint: '本地文件与指令已发送至 Muse，调用 muse_wait_events 可在任务完成或弹出确认按钮时自动唤醒。',
      };
    }

    const startTs = Date.now();
    const deadline = startTs + timeoutSec * 1000;
    let lastCandidate = '';
    let stableTicks = 0;
    let approvalTicks = 0;
    const retryState = { count: 0, lastAt: 0 };
    const wakeState = { woke: false, startedAt: startTs };

    while (Date.now() < deadline) {
      await sleep(420);
      const isGenerating = await this._probeGenerating(wsUrl);
      const conv = await this.readConversation(instanceId, 0);
      await this._tryWakeIfStuckWarming(instanceId, wsUrl, conv, wakeState);
      if (await this._tryAutoRetryIfFailed(wsUrl, conv, retryState)) {
        await sleep(350);
        continue;
      }
      const candidate = this._extractReplyDelta(conv, beforeCount, beforeRaw, cleanMsg, beforePromptHits);
      const approvals = conv.pendingApprovalButtons || [];

      if (!isGenerating && approvals.length > 0) {
        approvalTicks++;
        if (approvalTicks >= 2) {
          const out = {
            ok: true,
            id: instanceId,
            status: 'approval_required',
            requiresAction: true,
            files: filesMeta,
            pendingButtons: approvals,
            partialReply: candidate || lastCandidate,
            elapsedSec: Number(((Date.now() - startTs) / 1000).toFixed(1)),
          };
          this.manager.emit('mcp_task_event', { event: 'approval_required', ...out, ts: new Date().toISOString() });
          return out;
        }
      } else {
        approvalTicks = 0;
      }

      if (candidate && (!isGenerating || stableTicks >= 110)) {
        if (candidate === lastCandidate) {
          stableTicks++;
          if (stableTicks >= (isGenerating ? 110 : 2)) {
            const out = {
              ok: true,
              id: instanceId,
              status: 'completed',
              files: filesMeta,
              reply: candidate,
              elapsedSec: Number(((Date.now() - startTs) / 1000).toFixed(1)),
            };
            this.manager.emit('mcp_task_event', { event: 'task_completed', ...out, ts: new Date().toISOString() });
            return out;
          }
        } else {
          lastCandidate = candidate;
          stableTicks = 0;
        }
      } else if (candidate) {
        if (candidate === lastCandidate) stableTicks++;
        else {
          lastCandidate = candidate;
          stableTicks = 0;
        }
      } else {
        stableTicks = 0;
      }
    }

    return {
      ok: Boolean(lastCandidate),
      id: instanceId,
      status: lastCandidate ? 'partial_timeout' : 'timeout',
      timedOut: true,
      files: filesMeta,
      partialReply: lastCandidate,
      elapsedSec: Number(((Date.now() - startTs) / 1000).toFixed(1)),
    };
  }

  async broadcastFiles(
    filePaths,
    { instanceIds = null, message = '', waitForReply = true, timeoutSec = 120, autoSend = true } = {}
  ) {
    let targets = instanceIds;
    if (!targets || !targets.length) {
      const all = await this.manager.listInstances(false);
      targets = all.filter((x) => x.running).map((x) => x.id);
    }
    if (!targets.length) {
      return { ok: false, error: '当前没有运行中的 Muse 实例可供上传文件' };
    }
    const prepared = await this._prepareUploadPaths(filePaths);
    const pairs = await Promise.all(
      targets.map(async (iid) => {
        try {
          const res = await this.uploadFiles(iid, filePaths, {
            message,
            waitForReply,
            timeoutSec,
            autoSend,
            _prepared: prepared,
          });
          return [iid, res];
        } catch (err) {
          return [iid, { ok: false, id: iid, error: err.message }];
        }
      })
    );
    return {
      ok: pairs.some(([, r]) => r && r.ok),
      targets,
      files: prepared.filesMeta,
      results: Object.fromEntries(pairs),
    };
  }

  async newChat(instanceId) {
    const { wsUrl } = await this._requireReadyDesktopTarget(instanceId);
    const clickExactNew = `(() => {
      const els = Array.from(document.querySelectorAll('button, a, [role="button"]'));
      const exact = els.find(e => {
        const t = (e.innerText || e.getAttribute('aria-label') || e.title || '').trim().toLowerCase();
        return t === '新旁聊' || t === 'new side chat' || t === 'new chat' || t === '新聊天' || t === '新建对话';
      });
      if (exact) { exact.click(); return { ok: true, step: 'exact', clicked: (exact.innerText || exact.getAttribute('aria-label') || '').trim() }; }
      const toggle = els.find(e => {
        const t = (e.getAttribute('aria-label') || e.title || e.innerText || '').toLowerCase();
        return t.includes('打开聊天和旁聊') || t.includes('side chat') || t.includes('旁聊');
      });
      if (toggle) { toggle.click(); return { ok: true, step: 'toggled_drawer' }; }
      return { ok: false, error: 'New chat button not found' };
    })()`;
    let res = await evalJs(wsUrl, clickExactNew);
    if (res && res.step === 'toggled_drawer') {
      await sleep(320);
      const res2 = await evalJs(wsUrl, clickExactNew);
      if (res2 && res2.step === 'exact') {
        res = res2;
      }
    }
    return { id: instanceId, ...(res || {}) };
  }

  async clickButton(instanceId, buttonText) {
    const { wsUrl } = await this._requireReadyDesktopTarget(instanceId);
    const needle = String(buttonText || '').trim().toLowerCase();
    const res = await evalJs(
      wsUrl,
      `(() => {
        const needle = ${JSON.stringify(needle)};
        const els = Array.from(document.querySelectorAll('button, [role="button"], a'));
        const hit = els.find(e => {
          const label = ((e.innerText || '') + ' ' + (e.getAttribute('aria-label') || '') + ' ' + (e.title || '')).toLowerCase();
          return label.includes(needle);
        });
        if (!hit) return { ok: false, error: 'Button not found: ' + needle };
        hit.click();
        return { ok: true, clicked: (hit.innerText || hit.getAttribute('aria-label') || '').trim() };
      })()`
    );
    return { id: instanceId, ...(res || {}) };
  }

  async screenshot(instanceId, savePath = null) {
    const rec = this.manager.getInstanceRecord(instanceId);
    if (!(await isCdpAlive(rec.cdpPort))) {
      throw new Error(`窗口「${rec.name}」尚未打开。`);
    }
    const out = savePath
      ? path.resolve(savePath)
      : path.join(this.manager.screenshotsDir, `${instanceId}_${Date.now()}.png`);
    fs.mkdirSync(path.dirname(out), { recursive: true });

    // Fast path (~20ms): in-process native Muse.Host /frame capture (zero PowerShell spawn, works even off-screen!)
    const fastFrame = await fetchNativeBridgeFrame(rec.cdpPort, 'png', 2500);
    if (fastFrame && fastFrame.ok && fastFrame.b64) {
      const buf = Buffer.from(fastFrame.b64, 'base64');
      fs.writeFileSync(out, buf);
      return {
        id: instanceId,
        path: out,
        bytes: buf.length,
        dataUrl: `data:image/png;base64,${fastFrame.b64}`,
      };
    }

    // DPI-aware Win32 PrintWindow capture (works instantly for both embedded WS_CHILD and top-level desktop windows!)
    const ps = `
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class WinCap {
    public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    [DllImport("shcore.dll")] public static extern int SetProcessDpiAwareness(int value);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr hParent, EnumProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassNameW(IntPtr hWnd, StringBuilder sb, int max);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);
}
"@
try { [WinCap]::SetProcessDpiAwareness(2) | Out-Null } catch {}
try { [WinCap]::SetProcessDPIAware() | Out-Null } catch {}
$hit = Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'Muse\\.Host|Muse\\.Root' -and $_.CommandLine -like "*$($env:MC_DIR)*" } | Select-Object -First 1
if (-not $hit) { exit 1 }
$targetPid = [uint32]$hit.ProcessId
$script:foundHwnd = [IntPtr]::Zero
$cb = [WinCap+EnumProc]{
    param($h, $l)
    $wpid = [uint32]0
    [WinCap]::GetWindowThreadProcessId($h, [ref]$wpid) | Out-Null
    if ($wpid -eq $targetPid) {
        $sb = New-Object System.Text.StringBuilder 128
        [WinCap]::GetClassNameW($h, $sb, 128) | Out-Null
        if ($sb.ToString() -like '*WinUIDesktopWin32WindowClass*') {
            $rc0 = New-Object WinCap+RECT
            [WinCap]::GetWindowRect($h, [ref]$rc0) | Out-Null
            if (($rc0.Right - $rc0.Left) -ge 240 -and ($rc0.Bottom - $rc0.Top) -ge 180) {
                $script:foundHwnd = $h
                return $false
            }
        }
    }
    return $true
}
[WinCap]::EnumWindows($cb, [IntPtr]::Zero) | Out-Null
if ($script:foundHwnd -eq [IntPtr]::Zero) {
    [WinCap]::EnumWindows([WinCap+EnumProc]{ param($top, $l) [WinCap]::EnumChildWindows($top, $cb, [IntPtr]::Zero) | Out-Null; return ($script:foundHwnd -eq [IntPtr]::Zero) }, [IntPtr]::Zero) | Out-Null
}
if ($script:foundHwnd -eq [IntPtr]::Zero) { exit 1 }
$r = New-Object WinCap+RECT
[WinCap]::GetWindowRect($script:foundHwnd, [ref]$r) | Out-Null
$w = [Math]::Max(320, $r.Right - $r.Left)
$h = [Math]::Max(240, $r.Bottom - $r.Top)
$bmp = New-Object System.Drawing.Bitmap($w, $h)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $g.GetHdc()
[WinCap]::PrintWindow($script:foundHwnd, $hdc, 2) | Out-Null
$g.ReleaseHdc($hdc)
$g.Dispose()
$bmp.Save($env:MC_OUT, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
`;
    try {
      await execFileAsync('powershell.exe', ['-NoProfile', '-Command', ps], {
        env: { ...process.env, MC_DIR: rec.dataDir, MC_OUT: out },
      });
      const b64 = fs.readFileSync(out).toString('base64');
      return {
        id: instanceId,
        path: out,
        bytes: fs.statSync(out).size,
        dataUrl: `data:image/png;base64,${b64}`,
      };
    } catch {
      const target = await findPrimaryWebViewTarget(rec.cdpPort);
      const b64 = await captureScreenshotBase64(target.webSocketDebuggerUrl);
      fs.writeFileSync(out, Buffer.from(b64, 'base64'));
      return {
        id: instanceId,
        path: out,
        bytes: fs.statSync(out).size,
        dataUrl: `data:image/png;base64,${b64}`,
      };
    }
  }

  /**
   * Low-latency in-memory live screen frame for real-time split-screen remote control.
   * Zero disk writes for CDP WebView2 targets (~25ms per frame).
   */
  async liveFrame(instanceId, { quality = 76 } = {}) {
    const rec = this.manager.getInstanceRecord(instanceId);
    if (!(await isCdpAlive(rec.cdpPort))) {
      return { ok: false, running: false, id: instanceId, error: '窗口尚未打开' };
    }

    const [target, bridgeFrame] = await Promise.all([
      findPrimaryWebViewTarget(rec.cdpPort).catch(() => null),
      fetchNativeBridgeFrame(rec.cdpPort, 'jpeg', 2200),
    ]);
    const url = String((target && target.url) || '');

    // Fast ~20ms in-process native frame path (never blocks on off-screen DWM VSync!)
    if (bridgeFrame && bridgeFrame.ok && bridgeFrame.b64) {
      let meta = { vw: bridgeFrame.w || 1280, vh: bridgeFrame.h || 800, url, isGenerating: false };
      if (target && target.webSocketDebuggerUrl && url && url !== 'about:blank') {
        meta = await evalJs(
          target.webSocketDebuggerUrl,
          `(() => ({
            vw: window.innerWidth || document.documentElement.clientWidth || 1280,
            vh: window.innerHeight || document.documentElement.clientHeight || 800,
            url: location.href,
            isGenerating: /(仍在发送中|正在预热|正在回复|思考中|工作中)/.test((document.body?.innerText || '').slice(-160))
          }))()`,
          false,
          1800
        ).catch(() => meta);
      }
      return {
        ok: true,
        running: true,
        interactive: Boolean(url && url !== 'about:blank'),
        mode: 'native-bridge',
        id: instanceId,
        viewportWidth: meta.vw || bridgeFrame.w || 1280,
        viewportHeight: meta.vh || bridgeFrame.h || 800,
        url: meta.url || url || 'native://window',
        isGenerating: Boolean(meta.isGenerating),
        dataUrl: `data:${bridgeFrame.mime || 'image/jpeg'};base64,${bridgeFrame.b64}`,
      };
    }

    if (target && target.webSocketDebuggerUrl && url && url !== 'about:blank') {
      const wsUrl = target.webSocketDebuggerUrl;
      try {
        const [meta, b64] = await Promise.all([
          evalJs(
            wsUrl,
            `(() => ({
              vw: window.innerWidth || document.documentElement.clientWidth || 1280,
              vh: window.innerHeight || document.documentElement.clientHeight || 800,
              url: location.href,
              title: document.title,
              isGenerating: /(仍在发送中|正在预热|正在回复|思考中|工作中)/.test((document.body?.innerText || '').slice(-160))
            }))()`,
            false,
            3500
          ).catch(() => ({ vw: 1280, vh: 800, url, title: '' })),
          captureScreenshotBase64(wsUrl, 'jpeg', quality, 4000),
        ]);
        if (b64) {
          return {
            ok: true,
            running: true,
            interactive: true,
            mode: 'cdp',
            id: instanceId,
            viewportWidth: meta.vw || 1280,
            viewportHeight: meta.vh || 800,
            url: meta.url || url,
            isGenerating: Boolean(meta.isGenerating),
            dataUrl: `data:image/jpeg;base64,${b64}`,
          };
        }
      } catch {
        // Seamless Win32 PrintWindow fallback if compositor frame is ever busy
      }
    }

    // Native shell fallback before sign-in
    const snap = await this.screenshot(instanceId);
    return {
      ok: true,
      running: true,
      interactive: false,
      mode: 'win32',
      id: instanceId,
      viewportWidth: 1200,
      viewportHeight: 800,
      url: url || 'native://auth',
      isGenerating: false,
      dataUrl: snap.dataUrl,
    };
  }

  /**
   * Dispatches full native-grade remote mouse (move/down/up/click/dblclick/wheel), keyboard, IME text,
   * and clipboard shortcuts directly into Muse Desktop WebView2 over persistent CDP connection (~3ms latency).
   */
  async remoteInput(instanceId, payload = {}) {
    const { wsUrl } = await this._requireReadyDesktopTarget(instanceId);
    let vw = Number(payload.viewportWidth) || 0;
    let vh = Number(payload.viewportHeight) || 0;
    if (!vw || !vh) {
      const vp = await evalJs(
        wsUrl,
        `({ vw: window.innerWidth || 1280, vh: window.innerHeight || 760 })`,
        false,
        3000
      ).catch(() => ({ vw: 1280, vh: 760 }));
      vw = vp.vw || 1280;
      vh = vp.vh || 760;
    }
    const x = Math.max(1, Math.min(vw - 1, Math.round(Number(payload.normX ?? 0.5) * vw)));
    const y = Math.max(1, Math.min(vh - 1, Math.round(Number(payload.normY ?? 0.5) * vh)));
    const modifiers = Number(payload.modifiers || 0);

    const action = String(payload.type || 'click');
    const button = payload.button === 'right' ? 'right' : payload.button === 'middle' ? 'middle' : 'left';

    if (action === 'move') {
      await cdpCall(
        wsUrl,
        'Input.dispatchMouseEvent',
        { type: 'mouseMoved', x, y, button: payload.buttons ? 'left' : 'none', buttons: Number(payload.buttons || 0), modifiers },
        3000
      );
      return { ok: true, action, x, y };
    }

    if (action === 'down') {
      await cdpCall(
        wsUrl,
        'Input.dispatchMouseEvent',
        { type: 'mousePressed', x, y, button, buttons: button === 'right' ? 2 : 1, clickCount: Number(payload.clickCount || 1), modifiers },
        3000
      );
      return { ok: true, action, x, y };
    }

    if (action === 'up') {
      await cdpCall(
        wsUrl,
        'Input.dispatchMouseEvent',
        { type: 'mouseReleased', x, y, button, buttons: 0, clickCount: Number(payload.clickCount || 1), modifiers },
        3000
      );
      return { ok: true, action, x, y };
    }

    if (action === 'click' || action === 'dblclick') {
      const clickCount = action === 'dblclick' ? 2 : Number(payload.clickCount || 1);
      await cdpCall(wsUrl, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', modifiers }, 3000);
      await cdpCall(wsUrl, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons: 1, clickCount, modifiers }, 3000);
      await cdpCall(wsUrl, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, buttons: 0, clickCount, modifiers }, 3000);
      return { ok: true, action, x, y };
    }

    if (action === 'wheel') {
      const deltaX = Number(payload.deltaX || 0);
      const deltaY = Number(payload.deltaY || 0);
      await cdpCall(
        wsUrl,
        'Input.dispatchMouseEvent',
        { type: 'mouseWheel', x, y, deltaX, deltaY, modifiers },
        3000
      );
      return { ok: true, action, x, y, deltaX, deltaY };
    }

    if (action === 'text') {
      const text = String(payload.text || '');
      if (text) {
        await cdpCall(wsUrl, 'Input.insertText', { text }, 4000);
      }
      return { ok: true, action, length: text.length };
    }

    if (action === 'shortcut') {
      const cmd = String(payload.command || '');
      if (cmd === 'selectAll') {
        await evalJs(
          wsUrl,
          `(() => {
            const el = document.activeElement;
            if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT')) { el.select(); }
            else { document.execCommand('selectAll', false, null); }
          })()`,
          false,
          3000
        );
        return { ok: true, cmd };
      }
      if (cmd === 'copy') {
        const selectedText = await evalJs(
          wsUrl,
          `(() => {
            const el = document.activeElement;
            if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT')) {
              return el.value.substring(el.selectionStart || 0, el.selectionEnd || 0);
            }
            return String(window.getSelection() || '');
          })()`,
          false,
          3000
        );
        return { ok: true, cmd, selectedText: String(selectedText || '') };
      }
      if (cmd === 'cut') {
        const cutText = await evalJs(
          wsUrl,
          `(() => {
            const el = document.activeElement;
            let s = '';
            if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT')) {
              s = el.value.substring(el.selectionStart || 0, el.selectionEnd || 0);
            } else {
              s = String(window.getSelection() || '');
            }
            document.execCommand('cut');
            return s;
          })()`,
          false,
          3000
        );
        return { ok: true, cmd, selectedText: String(cutText || '') };
      }
      if (cmd === 'undo') {
        await evalJs(wsUrl, `document.execCommand('undo')`, false, 3000);
        return { ok: true, cmd };
      }
    }

    if (action === 'key') {
      const key = String(payload.key || 'Enter');
      const keyMap = {
        Enter: { key: 'Enter', code: 'Enter', vk: 13, text: modifiers & 8 ? '' : '\r' },
        Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
        Delete: { key: 'Delete', code: 'Delete', vk: 46 },
        Escape: { key: 'Escape', code: 'Escape', vk: 27 },
        Tab: { key: 'Tab', code: 'Tab', vk: 9 },
        ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
        ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
        ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
        ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
        Home: { key: 'Home', code: 'Home', vk: 36 },
        End: { key: 'End', code: 'End', vk: 35 },
        PageUp: { key: 'PageUp', code: 'PageUp', vk: 33 },
        PageDown: { key: 'PageDown', code: 'PageDown', vk: 34 },
      };
      const spec = keyMap[key] || { key, code: key, vk: 0 };
      await cdpCall(
        wsUrl,
        'Input.dispatchKeyEvent',
        {
          type: 'keyDown',
          key: spec.key,
          code: spec.code,
          windowsVirtualKeyCode: spec.vk,
          nativeVirtualKeyCode: spec.vk,
          text: spec.text || '',
          unmodifiedText: spec.text || '',
          modifiers,
        },
        3000
      );
      await cdpCall(
        wsUrl,
        'Input.dispatchKeyEvent',
        {
          type: 'keyUp',
          key: spec.key,
          code: spec.code,
          windowsVirtualKeyCode: spec.vk,
          nativeVirtualKeyCode: spec.vk,
          modifiers,
        },
        3000
      );
      return { ok: true, action, key };
    }

    throw new Error(`未知远程操作类型: ${action}`);
  }
}

module.exports = { ChatController };
