'use strict';
/**
 * Zero-dependency Chrome DevTools Protocol (CDP) client for WebView2 inside Official Muse Desktop.
 *
 * Uses a pure Node.js RFC 6455 WebSocket implementation over `http.request` (`agent: false`, no `Origin` header)
 * so connections to `127.0.0.1:<cdpPort>` NEVER get blocked by WebView2 Origin checks (HTTP 403) or hijacked
 * by Chromium/system proxy settings inside Electron Main Process.
 */
const http = require('http');
const crypto = require('crypto');
const { URL } = require('url');

function httpRequest(port, pathUrl, method = 'GET', timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: pathUrl, method, timeout: timeoutMs, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode || 0, text });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error(`CDP HTTP timeout on 127.0.0.1:${port}${pathUrl}`));
    });
    req.on('error', reject);
    req.end();
  });
}

async function isCdpAlive(port, timeoutMs = 1200) {
  try {
    const res = await httpRequest(port, '/json/version', 'GET', timeoutMs);
    if (res.status !== 200) return false;
    const j = JSON.parse(res.text);
    return Boolean(j && j.Browser);
  } catch {
    return false;
  }
}

async function listTargets(port, timeoutMs = 3000) {
  const res = await httpRequest(port, '/json/list', 'GET', timeoutMs);
  return JSON.parse(res.text || '[]');
}

async function findPrimaryWebViewTarget(port) {
  const targets = await listTargets(port);
  const pages = targets.filter(
    (t) => t.type === 'page' && !String(t.url || '').startsWith('devtools://')
  );
  const musePage = pages.find((t) => String(t.url || '').includes('muse.ai'));
  return musePage || pages[0] || null;
}

// ------------------------- Pure Node RFC 6455 Client Frame Encoder -------------------------
function encodeWsFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let hdrLen = 2;
  if (len >= 126 && len < 65536) hdrLen = 4;
  else if (len >= 65536) hdrLen = 10;

  const frame = Buffer.allocUnsafe(hdrLen + 4 + len);
  frame[0] = 0x80 | (opcode & 0x0f);
  if (len < 126) {
    frame[1] = 0x80 | len;
  } else if (len < 65536) {
    frame[1] = 0x80 | 126;
    frame.writeUInt16BE(len, 2);
  } else {
    frame[1] = 0x80 | 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
  }

  const mask = crypto.randomBytes(4);
  mask.copy(frame, hdrLen);
  const bodyOffset = hdrLen + 4;
  for (let i = 0; i < len; i++) {
    frame[bodyOffset + i] = payloadBuf[i] ^ mask[i & 3];
  }
  return frame;
}

// ------------------------- Persistent Loopback CDP WebSocket Pool -------------------------
const wsPool = new Map();

function getPooledSession(wsUrl) {
  const existing = wsPool.get(wsUrl);
  if (existing && existing.ready && existing.socket && !existing.socket.destroyed) {
    existing.lastUsed = Date.now();
    return Promise.resolve(existing);
  }
  if (existing && existing.connectingPromise) {
    return existing.connectingPromise;
  }

  const parsed = new URL(wsUrl);
  const entry = {
    wsUrl,
    socket: null,
    ready: false,
    nextId: 1,
    pending: new Map(),
    listeners: new Set(),
    lastUsed: Date.now(),
    connectingPromise: null,
  };

  const cleanup = (reasonErr) => {
    wsPool.delete(wsUrl);
    entry.ready = false;
    if (entry.socket && !entry.socket.destroyed) {
      try { entry.socket.destroy(); } catch {}
    }
    for (const [, waiter] of entry.pending) {
      clearTimeout(waiter.timer);
      waiter.reject(reasonErr || new Error('CDP WebSocket closed'));
    }
    entry.pending.clear();
  };

  entry.connectingPromise = new Promise((resolve, reject) => {
    const wsKey = crypto.randomBytes(16).toString('base64');
    const req = http.request({
      host: parsed.hostname || '127.0.0.1',
      port: Number(parsed.port),
      path: (parsed.pathname || '/') + (parsed.search || ''),
      method: 'GET',
      agent: false,
      headers: {
        Host: `${parsed.hostname || '127.0.0.1'}:${parsed.port}`,
        Upgrade: 'websocket',
        Connection: 'Upgrade',
        'Sec-WebSocket-Key': wsKey,
        'Sec-WebSocket-Version': '13',
      },
    });

    let settledOpen = false;
    const connectTimer = setTimeout(() => {
      if (!settledOpen) {
        settledOpen = true;
        req.destroy();
        const err = new Error('CDP WebSocket upgrade timeout');
        cleanup(err);
        reject(err);
      }
    }, 6000);

    req.on('upgrade', (_res, socket, head) => {
      if (settledOpen) {
        socket.destroy();
        return;
      }
      settledOpen = true;
      clearTimeout(connectTimer);
      socket.setNoDelay(true);
      entry.socket = socket;
      entry.ready = true;
      entry.connectingPromise = null;
      entry.lastUsed = Date.now();

      let rxBuf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
      let fragChunks = [];
      let fragOpcode = 0;

      const processBuffer = () => {
        while (rxBuf.length >= 2) {
          const b0 = rxBuf[0];
          const b1 = rxBuf[1];
          const fin = (b0 & 0x80) !== 0;
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;
          let payloadLen = b1 & 0x7f;
          let offset = 2;

          if (payloadLen === 126) {
            if (rxBuf.length < 4) return;
            payloadLen = rxBuf.readUInt16BE(2);
            offset = 4;
          } else if (payloadLen === 127) {
            if (rxBuf.length < 10) return;
            payloadLen = Number(rxBuf.readBigUInt64BE(2));
            offset = 10;
          }

          let maskKey = null;
          if (masked) {
            if (rxBuf.length < offset + 4) return;
            maskKey = rxBuf.subarray(offset, offset + 4);
            offset += 4;
          }

          if (rxBuf.length < offset + payloadLen) return;

          const data = Buffer.from(rxBuf.subarray(offset, offset + payloadLen));
          rxBuf = rxBuf.subarray(offset + payloadLen);

          if (masked && maskKey) {
            for (let i = 0; i < data.length; i++) data[i] ^= maskKey[i & 3];
          }

          if (opcode === 0x08) {
            // Close frame
            cleanup(new Error('CDP WebSocket closed by peer'));
            return;
          }
          if (opcode === 0x09) {
            // Ping -> Pong
            try { socket.write(encodeWsFrame(0x0a, data)); } catch {}
            continue;
          }
          if (opcode === 0x0a) continue;

          if (opcode !== 0x00) {
            fragOpcode = opcode;
            fragChunks = [data];
          } else {
            fragChunks.push(data);
          }

          if (fin) {
            const fullBuf = fragChunks.length === 1 ? fragChunks[0] : Buffer.concat(fragChunks);
            fragChunks = [];
            if (fragOpcode === 0x01) {
              try {
                const msg = JSON.parse(fullBuf.toString('utf8'));
                if (msg.id && entry.pending.has(msg.id)) {
                  const waiter = entry.pending.get(msg.id);
                  entry.pending.delete(msg.id);
                  clearTimeout(waiter.timer);
                  if (msg.error) {
                    waiter.reject(new Error(`CDP error: ${JSON.stringify(msg.error)}`));
                  } else {
                    waiter.resolve(msg.result || {});
                  }
                } else if (msg.method && entry.listeners.size > 0) {
                  entry.lastUsed = Date.now();
                  for (const fn of entry.listeners) {
                    try { fn(msg.method, msg.params || {}); } catch {}
                  }
                }
              } catch {}
            }
          }
        }
      };

      socket.on('data', (chunk) => {
        rxBuf = rxBuf.length ? Buffer.concat([rxBuf, chunk]) : chunk;
        processBuffer();
      });

      socket.on('close', () => cleanup(new Error('CDP WebSocket closed')));
      socket.on('error', (err) => cleanup(err));

      if (rxBuf.length) processBuffer();
      resolve(entry);
    });

    req.on('response', (res) => {
      if (!settledOpen) {
        settledOpen = true;
        clearTimeout(connectTimer);
        const err = new Error(`CDP WebSocket upgrade rejected (HTTP ${res.statusCode})`);
        cleanup(err);
        reject(err);
      }
    });

    req.on('error', (e) => {
      if (!settledOpen) {
        settledOpen = true;
        clearTimeout(connectTimer);
        const err = new Error(`CDP WebSocket connect error: ${e.message}`);
        cleanup(err);
        reject(err);
      }
    });

    req.end();
  });

  wsPool.set(wsUrl, entry);
  return entry.connectingPromise;
}

setInterval(() => {
  const now = Date.now();
  for (const [url, entry] of wsPool.entries()) {
    if (entry.ready && entry.pending.size === 0 && entry.listeners.size === 0 && now - entry.lastUsed > 45000) {
      wsPool.delete(url);
      try { entry.socket.destroy(); } catch {}
    }
  }
}, 20000).unref?.();

async function subscribeCdpEvents(wsUrl, handler) {
  const sess = await getPooledSession(wsUrl);
  sess.listeners.add(handler);
  return () => {
    sess.listeners.delete(handler);
  };
}

async function cdpCall(wsUrl, method, params = {}, timeoutMs = 25000) {
  const sess = await getPooledSession(wsUrl);
  const id = sess.nextId++;
  sess.lastUsed = Date.now();

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      sess.pending.delete(id);
      reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    sess.pending.set(id, { resolve, reject, timer });
    try {
      const payloadBuf = Buffer.from(JSON.stringify({ id, method, params }), 'utf8');
      sess.socket.write(encodeWsFrame(0x01, payloadBuf));
    } catch (err) {
      clearTimeout(timer);
      sess.pending.delete(id);
      wsPool.delete(wsUrl);
      reject(err);
    }
  });
}

async function evalJs(wsUrl, expression, awaitPromise = true, timeoutMs = 25000) {
  const res = await cdpCall(
    wsUrl,
    'Runtime.evaluate',
    {
      expression,
      awaitPromise,
      returnByValue: true,
      userGesture: true,
    },
    timeoutMs
  );
  if (res.exceptionDetails) {
    const d = res.exceptionDetails;
    const msg = (d.exception && d.exception.description) || d.text || JSON.stringify(d);
    throw new Error(`JS evaluation failed: ${msg}`);
  }
  return res.result ? res.result.value : undefined;
}

async function captureScreenshotBase64(wsUrl, format = 'png', quality = undefined, timeoutMs = 4500) {
  const params = {
    format,
    fromSurface: true,
    optimizeForSpeed: true,
  };
  if (format === 'jpeg' && typeof quality === 'number') {
    params.quality = quality;
  }
  const res = await cdpCall(wsUrl, 'Page.captureScreenshot', params, timeoutMs);
  return res.data || '';
}

module.exports = {
  isCdpAlive,
  listTargets,
  findPrimaryWebViewTarget,
  cdpCall,
  subscribeCdpEvents,
  evalJs,
  captureScreenshotBase64,
};
