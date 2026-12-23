#!/usr/bin/env node
'use strict';
/**
 * Muse Cockpit — Zero-Dependency Stdio MCP Server.
 * Auto-detects both newline-delimited JSON-RPC (MCP 2024-11-05 / 2025-03-26)
 * and Content-Length framed JSON-RPC.
 */
const fs = require('fs');
const http = require('http');
const path = require('path');
const { getDataHome } = require('../core/runtime-builder');
const { InstanceManager } = require('../core/instance-manager');
const { ChatController } = require('../core/chat-controller');
const { handleJsonRpcMessage } = require('./tools-dispatcher');

const manager = new InstanceManager();
const chat = new ChatController(manager);

function resolveActiveGatewayPort() {
  try {
    const pf = path.join(getDataHome(), 'gateway-port.json');
    if (fs.existsSync(pf)) {
      const j = JSON.parse(fs.readFileSync(pf, 'utf8'));
      if (j && Number(j.port) > 1024) return Number(j.port);
    }
  } catch {}
  return 18990;
}

function tryForwardToRunningGuiGateway(msg) {
  return new Promise((resolve) => {
    const body = Buffer.from(JSON.stringify(msg), 'utf8');
    const port = resolveActiveGatewayPort();
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        timeout: 610000,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': body.length,
        },
      },
      (res) => {
        if (res.statusCode === 202) return resolve({ handled: true, reply: null });
        if (res.statusCode !== 200) return resolve({ handled: false });
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            resolve({ handled: true, reply: parsed });
          } catch {
            resolve({ handled: false });
          }
        });
      }
    );
    req.on('error', () => resolve({ handled: false }));
    req.on('timeout', () => { req.destroy(); resolve({ handled: false }); });
    req.write(body);
    req.end();
  });
}

async function dispatchRpc(msg) {
  const fwd = await tryForwardToRunningGuiGateway(msg);
  if (fwd.handled) return fwd.reply;
  return handleJsonRpcMessage(manager, chat, 'stdio-mcp', msg);
}

let buffer = Buffer.alloc(0);
let currentFramingMode = 'jsonl';
let clientInitialized = false;

function sendResponse(payload, mode) {
  const m = mode || currentFramingMode;
  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  if (m === 'lsp') {
    process.stdout.write(`Content-Length: ${raw.length}\r\n\r\n`);
    process.stdout.write(raw);
  } else {
    process.stdout.write(raw);
    process.stdout.write('\n');
  }
}

function pushMcpTaskNotification(ev) {
  if (!clientInitialized) return;
  sendResponse({
    jsonrpc: '2.0',
    method: 'notifications/resources/updated',
    params: { uri: 'cockpit://state' },
  });
  sendResponse({
    jsonrpc: '2.0',
    method: 'notifications/message',
    params: {
      level: 'info',
      logger: 'muse-cockpit',
      data: ev,
    },
  });
}

manager.on('mcp_task_event', (ev) => {
  pushMcpTaskNotification(ev);
});

let lastGatewayEventSeq = -1;
setInterval(() => {
  if (!clientInitialized) return;
  const port = resolveActiveGatewayPort();
  const req = http.get({ host: '127.0.0.1', port, path: `/api/events?since=${Math.max(0, lastGatewayEventSeq)}`, timeout: 1200 }, (res) => {
    if (res.statusCode !== 200) return res.resume();
    let raw = '';
    res.setEncoding('utf8');
    res.on('data', (c) => (raw += c));
    res.on('end', () => {
      try {
        const j = JSON.parse(raw);
        if (lastGatewayEventSeq === -1) {
          lastGatewayEventSeq = Number(j.seq) || 0;
          return;
        }
        if (Array.isArray(j.events) && j.events.length) {
          for (const ev of j.events) pushMcpTaskNotification(ev);
        }
        if (typeof j.seq === 'number') lastGatewayEventSeq = j.seq;
      } catch {}
    });
  });
  req.on('error', () => {});
  req.on('timeout', () => req.destroy());
}, 1800).unref();

async function processBuffer() {
  while (buffer.length > 0) {
    // Trim leading whitespace (\r or \n) when looking for next message start
    let start = 0;
    while (start < buffer.length && (buffer[start] === 0x0d || buffer[start] === 0x0a || buffer[start] === 0x20)) {
      start++;
    }
    if (start > 0) {
      buffer = buffer.subarray(start);
    }
    if (buffer.length === 0) break;

    if (buffer[0] === 0x7b /* '{' */) {
      const nl = buffer.indexOf(0x0a);
      if (nl === -1) break;
      const line = buffer.subarray(0, nl).toString('utf8').trim();
      buffer = buffer.subarray(nl + 1);
      if (!line) continue;
      try {
        currentFramingMode = 'jsonl';
        const msg = JSON.parse(line);
        if (msg && msg.method === 'initialize') clientInitialized = true;
        const resp = await dispatchRpc(msg);
        if (resp) sendResponse(resp, 'jsonl');
      } catch (err) {
        process.stderr.write(`[muse-cockpit-mcp] parse error: ${err.message}\n`);
      }
    } else {
      // Content-Length header framing
      const sep = buffer.indexOf('\r\n\r\n');
      if (sep === -1) break;
      const headerStr = buffer.subarray(0, sep).toString('ascii');
      const m = headerStr.match(/Content-Length:\s*(\d+)/i);
      if (!m) {
        buffer = buffer.subarray(sep + 4);
        continue;
      }
      const len = Number(m[1]);
      if (buffer.length < sep + 4 + len) break;
      const bodyStr = buffer.subarray(sep + 4, sep + 4 + len).toString('utf8');
      buffer = buffer.subarray(sep + 4 + len);
      try {
        currentFramingMode = 'lsp';
        const msg = JSON.parse(bodyStr);
        if (msg && msg.method === 'initialize') clientInitialized = true;
        const resp = await dispatchRpc(msg);
        if (resp) sendResponse(resp, 'lsp');
      } catch (err) {
        process.stderr.write(`[muse-cockpit-mcp] lsp frame error: ${err.message}\n`);
      }
    }
  }
}

let processing = Promise.resolve();
process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  processing = processing.then(() => processBuffer()).catch((e) => {
    process.stderr.write(`[muse-cockpit-mcp] error: ${e.message}\n`);
  });
});
