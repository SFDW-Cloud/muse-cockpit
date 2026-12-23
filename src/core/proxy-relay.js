'use strict';
/**
 * Muse Cockpit — Zero-Config Universal Proxy Auto-Detector & Local Relay Engine.
 *
 * Capabilities:
 * 1. Automatic Protocol Probing (Zero manual protocol selection for beginners):
 *    Given raw `host:port` or `host:port:user:pass` without scheme, automatically probes
 *    SOCKS5 (RFC1928/1929), SOCKS4/4a, HTTP CONNECT, and HTTPS (TLS) CONNECT in parallel
 *    and locks onto the working protocol automatically.
 * 2. Universal Format & Share-Link Support (11+ protocols):
 *    - `http://`, `https://`, `socks5://`, `socks4://`
 *    - Raw `ip:port`, `ip:port:user:pass`, `user:pass@ip:port`, `ip:port@user:pass`, `ip|port|user|pass`
 *    - `ss://` (Shadowsocks SIP002 & legacy Base64)
 *    - `vless://` (XTLS-Vision, Reality, TLS, WS, gRPC, HTTPUpgrade, XHTTP, TCP/RAW)
 *    - `vmess://` (V2RayN Base64 JSON & URL style)
 *    - `trojan://` (TLS, Reality, WS, gRPC, TCP)
 *    - `hy2://` / `hysteria2://` (Hysteria 2)
 *    - `tuic://` (TUIC v5)
 *    - Base64-encoded multi-line subscription payloads in batch import
 * 3. Transparent Local Loopback Passwordless HTTP Relay (`http://127.0.0.1:<localPort>`):
 *    - Native Node.js relay for HTTP / HTTPS / SOCKS5 / SOCKS4 (zero extra processes, zero 407 popups)
 *    - Embedded open-source `xray.exe` / `sing-box.exe` runner for encrypted proxy share links
 */
const fs = require('fs');
const os = require('os');
const net = require('net');
const tls = require('tls');
const http = require('http');
const path = require('path');
const { URL } = require('url');
const { spawn } = require('child_process');

const SHARE_SCHEMES = new Set([
  'ss',
  'vless',
  'vmess',
  'trojan',
  'hy2',
  'hysteria2',
  'tuic',
]);

const STANDARD_SCHEMES = new Set([
  'http',
  'https',
  'socks5',
  'socks5h',
  'socks',
  'socks4',
  'socks4a',
]);

function safeBase64Decode(str) {
  let clean = String(str || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  while (clean.length % 4 !== 0) clean += '=';
  return Buffer.from(clean, 'base64').toString('utf8');
}

function pickFreeLocalPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

function waitTcpReady(port, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const s = net.connect(port, '127.0.0.1', () => {
        s.destroy();
        resolve(true);
      });
      s.once('error', () => {
        s.destroy();
        if (Date.now() >= deadline) {
          reject(new Error(`本地代理核心端口 ${port} 启动超时`));
        } else {
          setTimeout(tryOnce, 90);
        }
      });
    };
    tryOnce();
  });
}

const { ensureBundledAssetsExtracted } = require('./bundled-assets');

function locateProxyCoreBinary(binName) {
  const candidates = [];
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'proxy-core', binName));
  }
  const repoResCore = path.resolve(__dirname, '..', '..', 'resources', 'proxy-core', binName);
  candidates.push(repoResCore);
  const repoDistCore = path.resolve(__dirname, '..', '..', 'dist', 'MuseCockpit-win32-x64', 'resources', 'proxy-core', binName);
  candidates.push(repoDistCore);
  candidates.push(path.join(os.homedir(), '.muse-cockpit', 'proxy-core', binName));

  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }

  // Offline auto-extract from repo bundled chunks if freshly cloned
  try {
    const ex = ensureBundledAssetsExtracted();
    if (ex && ex.ready) {
      const afterPath = path.join(ex.resourcesDir, 'proxy-core', binName);
      if (fs.existsSync(afterPath)) return afterPath;
    }
  } catch {}

  // Fallback to system PATH if user installed xray / sing-box globally
  const rawPath = process.env.PATH || process.env.Path || '';
  for (const dir of rawPath.split(path.delimiter)) {
    const clean = dir.trim().replace(/^"+|"+$/g, '');
    if (!clean) continue;
    const p = path.join(clean, binName);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

// ------------------------- Share Link Parsers (SS / VLESS / VMess / Trojan / Hy2 / TUIC) -------------------------
function parseShareUri(uriStr, explicitAlias = '') {
  const raw = String(uriStr || '').trim();
  const schemeMatch = raw.match(/^([a-zA-Z0-9+.-]+):\/\//);
  if (!schemeMatch) throw new Error('无效的节点链接');
  let scheme = schemeMatch[1].toLowerCase();
  if (scheme === 'hysteria2') scheme = 'hy2';

  // 1. VMess Base64 JSON (`vmess://eyJ...`)
  if (scheme === 'vmess') {
    const body = raw.slice('vmess://'.length).trim();
    if (!body.includes('@')) {
      let j = null;
      try {
        j = JSON.parse(safeBase64Decode(body));
      } catch {
        throw new Error('VMess 链接 Base64 解析失败');
      }
      const host = String(j.add || '').trim();
      const port = Number(j.port) || 443;
      const alias = explicitAlias || String(j.ps || '').trim() || `VMess-${host}:${port}`;
      return {
        name: alias,
        protocol: 'vmess',
        host,
        port,
        username: String(j.id || ''),
        password: '',
        hasAuth: true,
        isShareUri: true,
        displayEndpoint: `${host}:${port}`,
        url: raw,
        vmessJson: j,
      };
    }
  }

  // 2. Shadowsocks (`ss://...`)
  if (scheme === 'ss') {
    let rest = raw.slice('ss://'.length);
    let tag = '';
    const hashIdx = rest.indexOf('#');
    if (hashIdx !== -1) {
      tag = decodeURIComponent(rest.slice(hashIdx + 1));
      rest = rest.slice(0, hashIdx);
    }
    let queryStr = '';
    const qIdx = rest.indexOf('?');
    if (qIdx !== -1) {
      queryStr = rest.slice(qIdx + 1);
      rest = rest.slice(0, qIdx);
    }
    if (!rest.includes('@')) {
      rest = safeBase64Decode(rest);
    }
    const atIdx = rest.lastIndexOf('@');
    if (atIdx === -1) throw new Error('Shadowsocks (ss://) 链接缺少服务器地址');
    let userInfo = rest.slice(0, atIdx);
    const hostPort = rest.slice(atIdx + 1);
    if (!userInfo.includes(':')) {
      userInfo = safeBase64Decode(userInfo);
    }
    const cIdx = userInfo.indexOf(':');
    if (cIdx === -1) throw new Error('Shadowsocks 加密方式与密码解析失败');
    const method = userInfo.slice(0, cIdx).trim();
    const password = decodeURIComponent(userInfo.slice(cIdx + 1).trim());

    const u = new URL(`http://${hostPort}`);
    const host = u.hostname;
    const port = Number(u.port);
    if (!host || !port) throw new Error('Shadowsocks 地址或端口无效');

    return {
      name: explicitAlias || tag || `SS-${host}:${port}`,
      protocol: 'ss',
      host,
      port,
      method,
      username: method,
      password,
      query: queryStr,
      hasAuth: true,
      isShareUri: true,
      displayEndpoint: `${host}:${port}`,
      url: raw,
    };
  }

  // 3. Standard URL-structured Share Links (`vless://`, `trojan://`, `hy2://`, `tuic://`)
  const parsedUrl = new URL(raw);
  const host = parsedUrl.hostname;
  const port = Number(parsedUrl.port) || 443;
  const tag = parsedUrl.hash ? decodeURIComponent(parsedUrl.hash.slice(1)) : '';
  const user = decodeURIComponent(parsedUrl.username || '');
  const pass = decodeURIComponent(parsedUrl.password || '');

  return {
    name: explicitAlias || tag || `${scheme.toUpperCase()}-${host}:${port}`,
    protocol: scheme,
    host,
    port,
    username: user,
    password: pass,
    params: Object.fromEntries(parsedUrl.searchParams.entries()),
    hasAuth: Boolean(user || pass),
    isShareUri: true,
    displayEndpoint: `${host}:${port}`,
    url: raw,
  };
}

// ------------------------- Flexible Line & Form Parser -------------------------
function parseProxyLine(rawLine) {
  let s = String(rawLine || '').trim();
  if (!s) throw new Error('代理内容为空');

  // Support optional alias prefix: "备注名 | 代理内容" (only when | is not ip|port|user|pass)
  let explicitName = '';
  if (s.includes('|')) {
    const pipeParts = s.split('|').map((x) => x.trim());
    if (pipeParts.length === 2 && (pipeParts[1].includes(':') || pipeParts[1].includes('://'))) {
      explicitName = pipeParts[0];
      s = pipeParts[1];
    } else if (pipeParts.length === 4 && /^\d+$/.test(pipeParts[1])) {
      // ip|port|user|pass
      return {
        name: '',
        protocol: 'auto',
        autoDetect: true,
        host: pipeParts[0],
        port: Number(pipeParts[1]),
        username: pipeParts[2],
        password: pipeParts[3],
      };
    }
  }

  // Case 1: Has scheme://
  const schemeMatch = s.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (SHARE_SCHEMES.has(scheme)) {
      return parseShareUri(s, explicitName);
    }
    if (!STANDARD_SCHEMES.has(scheme)) {
      throw new Error(`暂不支持的代理协议前缀: ${scheme}://`);
    }
    const u = new URL(s);
    let normProto = 'http';
    if (scheme === 'https') normProto = 'https';
    else if (scheme === 'socks4' || scheme === 'socks4a') normProto = 'socks4';
    else if (scheme.startsWith('socks')) normProto = 'socks5';
    const tag = u.hash ? decodeURIComponent(u.hash.slice(1)) : '';
    return {
      name: explicitName || tag,
      protocol: normProto,
      autoDetect: false,
      host: u.hostname,
      port: Number(u.port) || (normProto === 'https' ? 443 : 1080),
      username: decodeURIComponent(u.username || ''),
      password: decodeURIComponent(u.password || ''),
    };
  }

  // Case 2: Contains '@' — could be `user:pass@host:port` OR `host:port@user:pass`
  if (s.includes('@')) {
    const atIdx = s.lastIndexOf('@');
    const left = s.slice(0, atIdx).trim();
    const right = s.slice(atIdx + 1).trim();
    const leftLooksHostPort = /^[a-zA-Z0-9.-]+:\d{1,5}$/.test(left);
    const rightLooksHostPort = /^[a-zA-Z0-9.-]+:\d{1,5}$/.test(right);

    let hostPort = right;
    let userPass = left;
    if (leftLooksHostPort && !rightLooksHostPort) {
      hostPort = left;
      userPass = right;
    }
    const cHost = hostPort.lastIndexOf(':');
    if (cHost <= 0) throw new Error(`无法解析代理地址与端口: ${s}`);
    const cUser = userPass.indexOf(':');
    return {
      name: explicitName,
      protocol: 'auto',
      autoDetect: true,
      host: hostPort.slice(0, cHost).trim(),
      port: Number(hostPort.slice(cHost + 1).trim()),
      username: cUser >= 0 ? userPass.slice(0, cUser).trim() : userPass.trim(),
      password: cUser >= 0 ? userPass.slice(cUser + 1).trim() : '',
    };
  }

  // Case 3: Space / Tab separated `ip port [user pass]`
  if (/\s+/.test(s) && !s.includes(':')) {
    const tokens = s.split(/\s+/).filter(Boolean);
    if (tokens.length === 2 || tokens.length >= 4) {
      return {
        name: explicitName,
        protocol: 'auto',
        autoDetect: true,
        host: tokens[0],
        port: Number(tokens[1]),
        username: tokens[2] || '',
        password: tokens.slice(3).join(' ') || '',
      };
    }
  }

  // Case 4: Colon separated `host:port` or `host:port:user:pass`
  const parts = s.split(':');
  if (parts.length === 2) {
    return {
      name: explicitName,
      protocol: 'auto',
      autoDetect: true,
      host: parts[0].trim(),
      port: Number(parts[1].trim()),
      username: '',
      password: '',
    };
  }
  if (parts.length >= 4) {
    return {
      name: explicitName,
      protocol: 'auto',
      autoDetect: true,
      host: parts[0].trim(),
      port: Number(parts[1].trim()),
      username: parts[2].trim(),
      password: parts.slice(3).join(':').trim(),
    };
  }

  throw new Error(`无法识别的代理格式: ${s}`);
}

function normalizeProxyInput(input = {}) {
  if (typeof input === 'string') {
    input = parseProxyLine(input);
  }

  // If user pasted a full share link or ip:port:user:pass into `host`, `url`, or `raw`, parse it directly!
  const candidateRaw = String(input.raw || input.url || '').trim();
  const hostField = String(input.host || '').trim();
  if (
    /^[a-zA-Z0-9+.-]+:\/\//.test(hostField) ||
    (hostField.includes(':') && !hostField.startsWith('['))
  ) {
    const parsedFromHost = parseProxyLine(hostField);
    input = {
      ...parsedFromHost,
      name: String(input.name || '').trim() || parsedFromHost.name,
      username: String(input.username || '').trim() || parsedFromHost.username,
      password: String(input.password || '').trim() || parsedFromHost.password,
      notes: input.notes,
    };
  } else if ((!hostField || !Number(input.port) || SHARE_SCHEMES.has(String(input.protocol || '').toLowerCase())) && candidateRaw) {
    const parsedFromUrl = parseProxyLine(candidateRaw);
    input = {
      ...parsedFromUrl,
      name: String(input.name || '').trim() || parsedFromUrl.name,
      protocol: (input.protocol && input.protocol !== 'auto') ? input.protocol : parsedFromUrl.protocol,
      host: hostField || parsedFromUrl.host,
      port: Number(input.port) || parsedFromUrl.port,
      username: String(input.username ?? '').trim() || parsedFromUrl.username,
      password: String(input.password ?? '').trim() || parsedFromUrl.password,
      notes: input.notes,
    };
  }

  const protoRaw = String(input.protocol || 'auto').trim().toLowerCase();
  if (input.isShareUri || SHARE_SCHEMES.has(protoRaw)) {
    const shareObj = input.isShareUri ? input : parseShareUri(candidateRaw || hostField, input.name);
    return {
      ...shareObj,
      name: String(input.name || '').trim() || shareObj.name,
      notes: String(input.notes || '').trim(),
    };
  }

  let protocol = protoRaw;
  let autoDetect = Boolean(input.autoDetect || !input.protocol || protoRaw === 'auto');
  if (protocol === 'socks' || protocol === 'socks5h') protocol = 'socks5';
  if (protocol === 'socks4a') protocol = 'socks4';
  if (!['http', 'https', 'socks5', 'socks4', 'auto'].includes(protocol)) {
    protocol = 'auto';
    autoDetect = true;
  }

  const host = String(input.host || '').trim();
  const port = Number(input.port) || 0;
  const username = String(input.username ?? '').trim();
  const password = String(input.password ?? '').trim();
  const name = String(input.name || '').trim();
  const notes = String(input.notes || '').trim();

  if (!host) throw new Error('请填写代理地址或直接粘贴节点链接');
  if (!port || port < 1 || port > 65535) throw new Error('请填写有效的端口号 (1 - 65535)');

  const effectiveScheme = protocol === 'auto' ? 'http' : protocol;
  const authPart = username
    ? `${encodeURIComponent(username)}:${encodeURIComponent(password)}@`
    : '';
  const url = `${effectiveScheme}://${authPart}${host}:${port}`;
  const displayEndpoint = `${host}:${port}`;

  return {
    name: name || displayEndpoint,
    protocol: effectiveScheme,
    autoDetect,
    isShareUri: false,
    host,
    port,
    username,
    password,
    hasAuth: Boolean(username || password),
    displayEndpoint,
    url,
    notes,
  };
}

// ------------------------- Automatic Protocol Handshake Sniffer -------------------------
function probeSocks5Once(cfg, timeoutMs = 2600) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: cfg.host, port: cfg.port });
    let buf = Buffer.alloc(0);
    let stage = 0;
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error('socks5 timeout'));
    }, timeoutMs);
    const fail = (e) => {
      clearTimeout(timer);
      sock.destroy();
      reject(e);
    };
    sock.once('error', fail);
    sock.once('connect', () => {
      const hasAuth = Boolean(cfg.username || cfg.password);
      sock.write(hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]));
    });
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (stage === 0 && buf.length >= 2) {
        if (buf[0] !== 0x05) return fail(new Error('not socks5'));
        const m = buf[1];
        buf = buf.slice(2);
        if (m === 0x00) {
          clearTimeout(timer);
          sock.destroy();
          return resolve('socks5');
        }
        if (m === 0x02 && (cfg.username || cfg.password)) {
          stage = 1;
          const u = Buffer.from(cfg.username || '', 'utf8');
          const p = Buffer.from(cfg.password || '', 'utf8');
          sock.write(Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p]));
        } else {
          return fail(new Error('socks5 auth mismatch'));
        }
      }
      if (stage === 1 && buf.length >= 2) {
        clearTimeout(timer);
        sock.destroy();
        if (buf[1] === 0x00) return resolve('socks5');
        return fail(new Error('socks5 bad credentials'));
      }
    });
  });
}

function probeHttpOrHttpsOnce(cfg, useTls = false, timeoutMs = 2800) {
  return new Promise((resolve, reject) => {
    const onConnected = (sock) => {
      const authHdr = cfg.username || cfg.password
        ? `Proxy-Authorization: Basic ${Buffer.from(`${cfg.username}:${cfg.password}`).toString('base64')}\r\n`
        : '';
      sock.write(
        `CONNECT www.cloudflare.com:443 HTTP/1.1\r\nHost: www.cloudflare.com:443\r\n${authHdr}\r\n`
      );
    };
    const sock = useTls
      ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host, rejectUnauthorized: false }, () => onConnected(sock))
      : net.connect({ host: cfg.host, port: cfg.port }, () => onConnected(sock));

    let acc = '';
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error('http probe timeout'));
    }, timeoutMs);
    sock.once('error', (e) => {
      clearTimeout(timer);
      sock.destroy();
      reject(e);
    });
    sock.on('data', (d) => {
      acc += d.toString('utf8');
      if (acc.includes('\r\n') || acc.length >= 16) {
        clearTimeout(timer);
        sock.destroy();
        if (/^HTTP\/1\.[01]\s+(200|407|403|400|502)/i.test(acc)) {
          if (/^HTTP\/1\.[01]\s+407/i.test(acc) && (cfg.username || cfg.password)) {
            return reject(new Error('HTTP 代理用户名或密码错误 (407)'));
          }
          return resolve(useTls ? 'https' : 'http');
        }
        reject(new Error('not http proxy'));
      }
    });
  });
}

function probeSocks4Once(cfg, timeoutMs = 2600) {
  if (cfg.username && cfg.password) {
    return Promise.reject(new Error('socks4 does not use password'));
  }
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: cfg.host, port: cfg.port });
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error('socks4 timeout'));
    }, timeoutMs);
    sock.once('error', (e) => {
      clearTimeout(timer);
      sock.destroy();
      reject(e);
    });
    sock.once('connect', () => {
      // SOCKS4 CONNECT 1.1.1.1:443
      const userBuf = Buffer.from(cfg.username || '', 'utf8');
      const pkt = Buffer.concat([
        Buffer.from([0x04, 0x01, 0x01, 0xbb, 1, 1, 1, 1]),
        userBuf,
        Buffer.from([0x00]),
      ]);
      sock.write(pkt);
    });
    sock.once('data', (d) => {
      clearTimeout(timer);
      sock.destroy();
      if (d.length >= 2 && d[0] === 0x00 && d[1] === 0x5a) {
        return resolve('socks4');
      }
      reject(new Error('not socks4'));
    });
  });
}

async function autoDetectProxyProtocol(input) {
  const norm = normalizeProxyInput(input);
  if (norm.isShareUri || !norm.autoDetect) {
    return norm;
  }

  // Probe SOCKS5, HTTP, HTTPS, and SOCKS4 concurrently; fastest valid handshake wins!
  try {
    const detected = await Promise.any([
      probeSocks5Once(norm),
      probeHttpOrHttpsOnce(norm, false),
      probeHttpOrHttpsOnce(norm, true),
      probeSocks4Once(norm),
    ]);
    return normalizeProxyInput({
      ...norm,
      protocol: detected,
      autoDetect: false,
      url: undefined,
    });
  } catch {
    // Fallback to HTTP if offline during add, will re-detect on test
    return { ...norm, autoDetect: false };
  }
}

function expandBatchTextLines(rawText) {
  let text = String(rawText || '').trim();
  if (!text) return [];
  // If user pasted a single Base64 subscription blob, auto-decode it!
  if (!text.includes('\n') && !text.includes(':') && !text.includes('://') && text.length > 24) {
    try {
      const decoded = safeBase64Decode(text).trim();
      if (decoded.includes('://') || decoded.includes(':')) {
        text = decoded;
      }
    } catch {}
  }
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
}

// ------------------------- Native Node Tunnel Connectors (SOCKS5 / SOCKS4 / HTTP / HTTPS) -------------------------
function readBytesFromSocket(sock, minBytes, initialBuf = Buffer.alloc(0), timeoutMs = 12000) {
  if (initialBuf.length >= minBytes) {
    return Promise.resolve({
      chunk: initialBuf.subarray(0, minBytes),
      rest: initialBuf.subarray(minBytes),
    });
  }
  return new Promise((resolve, reject) => {
    let acc = initialBuf;
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Proxy handshake timeout'));
    }, timeoutMs);

    function onData(d) {
      acc = Buffer.concat([acc, d]);
      if (acc.length >= minBytes) {
        cleanup();
        resolve({ chunk: acc.subarray(0, minBytes), rest: acc.subarray(minBytes) });
      }
    }
    function onErr(e) { cleanup(); reject(e); }
    function onClose() { cleanup(); reject(new Error('Upstream closed during handshake')); }
    function cleanup() {
      clearTimeout(timer);
      sock.removeListener('data', onData);
      sock.removeListener('error', onErr);
      sock.removeListener('close', onClose);
    }

    sock.on('data', onData);
    sock.on('error', onErr);
    sock.on('close', onClose);
  });
}

async function openSocks5Tunnel(proxyCfg, targetHost, targetPort) {
  const sock = await new Promise((resolve, reject) => {
    const s = net.connect({ host: proxyCfg.host, port: proxyCfg.port }, () => resolve(s));
    s.setTimeout(12000, () => s.destroy(new Error('SOCKS5 TCP connect timeout')));
    s.once('error', reject);
  });
  sock.setTimeout(0);

  let leftover = Buffer.alloc(0);
  try {
    const hasAuth = Boolean(proxyCfg.username || proxyCfg.password);
    sock.write(hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]));

    let r = await readBytesFromSocket(sock, 2, leftover);
    leftover = r.rest;
    if (r.chunk[0] !== 0x05) throw new Error('Invalid SOCKS5 version byte');
    const method = r.chunk[1];

    if (method === 0x02) {
      const uBuf = Buffer.from(proxyCfg.username || '', 'utf8');
      const pBuf = Buffer.from(proxyCfg.password || '', 'utf8');
      sock.write(Buffer.concat([Buffer.from([0x01, uBuf.length]), uBuf, Buffer.from([pBuf.length]), pBuf]));
      r = await readBytesFromSocket(sock, 2, leftover);
      leftover = r.rest;
      if (r.chunk[1] !== 0x00) throw new Error('SOCKS5 用户名或密码认证失败');
    } else if (method !== 0x00) {
      throw new Error(`SOCKS5 不支持的认证方式 (0x${method.toString(16)})`);
    }

    const hostBuf = Buffer.from(targetHost, 'utf8');
    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(Number(targetPort), 0);
    sock.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]), hostBuf, portBuf]));

    r = await readBytesFromSocket(sock, 4, leftover);
    leftover = r.rest;
    if (r.chunk[1] !== 0x00) throw new Error(`SOCKS5 连接目标失败 (code=${r.chunk[1]})`);

    const atyp = r.chunk[3];
    let addrSkip = 0;
    if (atyp === 0x01) addrSkip = 6;
    else if (atyp === 0x04) addrSkip = 18;
    else if (atyp === 0x03) {
      const lenR = await readBytesFromSocket(sock, 1, leftover);
      leftover = lenR.rest;
      addrSkip = lenR.chunk[0] + 2;
    }
    if (addrSkip > 0) {
      const tailR = await readBytesFromSocket(sock, addrSkip, leftover);
      leftover = tailR.rest;
    }
    return { sock, leftover };
  } catch (err) {
    sock.destroy();
    throw err;
  }
}

async function openSocks4Tunnel(proxyCfg, targetHost, targetPort) {
  const sock = await new Promise((resolve, reject) => {
    const s = net.connect({ host: proxyCfg.host, port: proxyCfg.port }, () => resolve(s));
    s.setTimeout(12000, () => s.destroy(new Error('SOCKS4 TCP connect timeout')));
    s.once('error', reject);
  });
  sock.setTimeout(0);

  try {
    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(Number(targetPort), 0);
    const userBuf = Buffer.from(proxyCfg.username || '', 'utf8');
    const isIpv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(targetHost);
    let pkt;
    if (isIpv4) {
      const ipBytes = targetHost.split('.').map((n) => Number(n));
      pkt = Buffer.concat([Buffer.from([0x04, 0x01]), portBuf, Buffer.from(ipBytes), userBuf, Buffer.from([0x00])]);
    } else {
      // SOCKS4a domain extension (0.0.0.1 + user\0 + domain\0)
      const domBuf = Buffer.from(targetHost, 'utf8');
      pkt = Buffer.concat([
        Buffer.from([0x04, 0x01]),
        portBuf,
        Buffer.from([0, 0, 0, 1]),
        userBuf,
        Buffer.from([0x00]),
        domBuf,
        Buffer.from([0x00]),
      ]);
    }
    sock.write(pkt);
    const r = await readBytesFromSocket(sock, 8);
    if (r.chunk[1] !== 0x5a) throw new Error(`SOCKS4 连接被拒绝 (0x${r.chunk[1].toString(16)})`);
    return { sock, leftover: r.rest };
  } catch (err) {
    sock.destroy();
    throw err;
  }
}

async function openUpstreamHttpConnectTunnel(proxyCfg, targetHost, targetPort) {
  const useTls = proxyCfg.protocol === 'https';
  const sock = await new Promise((resolve, reject) => {
    const s = useTls
      ? tls.connect({ host: proxyCfg.host, port: proxyCfg.port, servername: proxyCfg.host, rejectUnauthorized: false }, () => resolve(s))
      : net.connect({ host: proxyCfg.host, port: proxyCfg.port }, () => resolve(s));
    s.setTimeout(12000, () => s.destroy(new Error('HTTP proxy connect timeout')));
    s.once('error', reject);
  });
  sock.setTimeout(0);

  const authHeader = proxyCfg.hasAuth
    ? `Proxy-Authorization: Basic ${Buffer.from(`${proxyCfg.username}:${proxyCfg.password}`).toString('base64')}\r\n`
    : '';
  sock.write(
    `CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\n` +
    `Host: ${targetHost}:${targetPort}\r\n` +
    authHeader +
    `Proxy-Connection: Keep-Alive\r\n\r\n`
  );

  return new Promise((resolve, reject) => {
    let hdrBuf = Buffer.alloc(0);
    const timer = setTimeout(() => {
      cleanup();
      sock.destroy();
      reject(new Error('Upstream HTTP CONNECT response timeout'));
    }, 12000);

    function onData(chunk) {
      hdrBuf = Buffer.concat([hdrBuf, chunk]);
      const endIdx = hdrBuf.indexOf('\r\n\r\n');
      if (endIdx !== -1) {
        cleanup();
        const headText = hdrBuf.subarray(0, endIdx).toString('utf8');
        const firstLine = headText.split('\r\n')[0] || '';
        const match = firstLine.match(/^HTTP\/1\.[01]\s+(\d+)/i);
        const code = match ? Number(match[1]) : 0;
        if (code !== 200) {
          sock.destroy();
          return reject(new Error(`上游代理返回状态 ${code}`));
        }
        resolve({ sock, leftover: hdrBuf.subarray(endIdx + 4) });
      }
    }
    function onErr(e) { cleanup(); reject(e); }
    function onClose() { cleanup(); reject(new Error('Upstream HTTP proxy closed before 200 OK')); }
    function cleanup() {
      clearTimeout(timer);
      sock.removeListener('data', onData);
      sock.removeListener('error', onErr);
      sock.removeListener('close', onClose);
    }

    sock.on('data', onData);
    sock.on('error', onErr);
    sock.on('close', onClose);
  });
}

// ------------------------- Xray & Sing-box Outbound Config Builders -------------------------
function buildXrayStreamSettings(params = {}, defaultSni = '') {
  const netType = String(params.type || params.net || 'tcp').toLowerCase();
  const security = String(params.security || params.tls || 'none').toLowerCase();
  const stream = { network: netType === 'raw' ? 'tcp' : netType };

  if (security === 'reality') {
    stream.security = 'reality';
    stream.realitySettings = {
      show: false,
      fingerprint: params.fp || 'chrome',
      serverName: params.sni || params.host || defaultSni,
      publicKey: params.pbk || '',
      shortId: params.sid || '',
      spiderX: params.spx || '',
    };
  } else if (security === 'tls') {
    stream.security = 'tls';
    stream.tlsSettings = {
      serverName: params.sni || params.host || defaultSni,
      allowInsecure: params.allowInsecure === '1' || params.insecure === '1',
      fingerprint: params.fp || 'chrome',
    };
    if (params.alpn) {
      stream.tlsSettings.alpn = String(params.alpn).split(',').map((s) => s.trim()).filter(Boolean);
    }
  }

  if (netType === 'ws') {
    stream.wsSettings = {
      path: params.path || '/',
      headers: params.host ? { Host: params.host } : {},
    };
  } else if (netType === 'grpc') {
    stream.grpcSettings = {
      serviceName: params.serviceName || '',
      multiMode: params.mode === 'multi',
    };
  } else if (netType === 'httpupgrade') {
    stream.httpupgradeSettings = {
      path: params.path || '/',
      host: params.host || defaultSni,
    };
  } else if (netType === 'xhttp' || netType === 'splithttp') {
    stream.network = 'xhttp';
    stream.xhttpSettings = {
      path: params.path || '/',
      host: params.host || defaultSni,
    };
  }
  return stream;
}

function buildXrayConfig(cfg, localHttpPort) {
  let outbound = null;

  if (cfg.protocol === 'ss') {
    outbound = {
      protocol: 'shadowsocks',
      settings: {
        servers: [
          {
            address: cfg.host,
            port: cfg.port,
            method: cfg.method || cfg.username,
            password: cfg.password,
          },
        ],
      },
    };
  } else if (cfg.protocol === 'vless') {
    const p = cfg.params || {};
    outbound = {
      protocol: 'vless',
      settings: {
        vnext: [
          {
            address: cfg.host,
            port: cfg.port,
            users: [
              {
                id: cfg.username,
                encryption: p.encryption || 'none',
                flow: p.flow || '',
              },
            ],
          },
        ],
      },
      streamSettings: buildXrayStreamSettings(p, cfg.host),
    };
  } else if (cfg.protocol === 'vmess') {
    const j = cfg.vmessJson || {};
    const p = cfg.params || {
      type: j.net || 'tcp',
      security: j.tls || 'none',
      sni: j.sni || j.host || cfg.host,
      host: j.host || '',
      path: j.path || '/',
      fp: j.fp || 'chrome',
      alpn: j.alpn || '',
      serviceName: j.path || '',
    };
    outbound = {
      protocol: 'vmess',
      settings: {
        vnext: [
          {
            address: cfg.host,
            port: cfg.port,
            users: [
              {
                id: j.id || cfg.username,
                alterId: Number(j.aid) || 0,
                security: j.scy || 'auto',
              },
            ],
          },
        ],
      },
      streamSettings: buildXrayStreamSettings(p, cfg.host),
    };
  } else if (cfg.protocol === 'trojan') {
    const p = { security: 'tls', ...(cfg.params || {}) };
    outbound = {
      protocol: 'trojan',
      settings: {
        servers: [
          {
            address: cfg.host,
            port: cfg.port,
            password: cfg.username || cfg.password,
          },
        ],
      },
      streamSettings: buildXrayStreamSettings(p, cfg.host),
    };
  }

  if (!outbound) return null;
  return {
    log: { loglevel: 'none' },
    inbounds: [
      {
        listen: '127.0.0.1',
        port: localHttpPort,
        protocol: 'http',
        settings: { allowTransparent: false },
      },
    ],
    outbounds: [outbound],
  };
}

function buildSingBoxConfig(cfg, localHttpPort) {
  const p = cfg.params || {};
  let outbound = null;
  if (cfg.protocol === 'hy2') {
    outbound = {
      type: 'hysteria2',
      tag: 'proxy',
      server: cfg.host,
      server_port: cfg.port,
      password: cfg.username || cfg.password,
      tls: {
        enabled: true,
        server_name: p.sni || p.peer || cfg.host,
        insecure: p.insecure === '1' || p.allowInsecure === '1',
      },
    };
    if (p.obfs && p.obfs !== 'none') {
      outbound.obfs = { type: p.obfs, password: p['obfs-password'] || '' };
    }
  } else if (cfg.protocol === 'tuic') {
    outbound = {
      type: 'tuic',
      tag: 'proxy',
      server: cfg.host,
      server_port: cfg.port,
      uuid: cfg.username,
      password: cfg.password,
      congestion_control: p.congestion_control || 'bbr',
      udp_relay_mode: p.udp_relay_mode || 'native',
      tls: {
        enabled: true,
        server_name: p.sni || cfg.host,
        insecure: p.insecure === '1' || p.allowInsecure === '1',
        alpn: p.alpn ? String(p.alpn).split(',') : ['h3'],
      },
    };
  } else if (cfg.protocol === 'ss') {
    outbound = {
      type: 'shadowsocks',
      tag: 'proxy',
      server: cfg.host,
      server_port: cfg.port,
      method: cfg.method || cfg.username,
      password: cfg.password,
    };
  }

  if (!outbound) return null;
  return {
    log: { disabled: true },
    inbounds: [
      {
        type: 'http',
        tag: 'http-in',
        listen: '127.0.0.1',
        listen_port: localHttpPort,
      },
    ],
    outbounds: [outbound],
  };
}

// ------------------------- Unified Loopback Relay Pool -------------------------
class LocalProxyRelayPool {
  constructor() {
    this._relays = new Map();
    this._tmpDir = path.join(os.homedir(), '.muse-cockpit', 'tmp', 'proxy-cores');
    try { fs.mkdirSync(this._tmpDir, { recursive: true }); } catch {}

    process.on('exit', () => {
      for (const item of this._relays.values()) {
        if (item.child) {
          try { item.child.kill(); } catch {}
        }
      }
    });
  }

  async resolveEffectiveLocalProxy(proxyInput) {
    if (!proxyInput) return '';
    if (typeof proxyInput === 'string' && !proxyInput.trim()) return '';

    const cfg = await autoDetectProxyProtocol(proxyInput);
    if (cfg.protocol === 'http' && !cfg.hasAuth && !cfg.isShareUri) {
      return `http://${cfg.host}:${cfg.port}`;
    }

    const key = cfg.url;
    const existing = this._relays.get(key);
    if (existing) {
      if (!existing.child || existing.child.exitCode === null) {
        return existing.localUrl;
      }
      this._relays.delete(key);
    }

    // Encrypted Share Links -> Spawn embedded Xray or Sing-box core
    if (cfg.isShareUri || SHARE_SCHEMES.has(cfg.protocol)) {
      return this._spawnExternalCoreRelay(key, cfg);
    }

    // Standard HTTP(S) with Auth / SOCKS5 / SOCKS4 -> Native Node.js in-process relay
    return this._startNativeNodeRelay(key, cfg);
  }

  async _spawnExternalCoreRelay(key, cfg) {
    const localPort = await pickFreeLocalPort();
    const useSingBox = cfg.protocol === 'hy2' || cfg.protocol === 'tuic';
    let binPath = useSingBox ? locateProxyCoreBinary('sing-box.exe') : locateProxyCoreBinary('xray.exe');
    let engine = useSingBox ? 'sing-box' : 'xray';

    if (!binPath && !useSingBox && cfg.protocol === 'ss') {
      binPath = locateProxyCoreBinary('sing-box.exe');
      engine = 'sing-box';
    }
    if (!binPath) {
      throw new Error(`未找到内置 ${engine} 协议组件，无法启动 ${cfg.protocol.toUpperCase()} 节点`);
    }

    const cfgObj = engine === 'sing-box'
      ? buildSingBoxConfig(cfg, localPort)
      : buildXrayConfig(cfg, localPort);
    if (!cfgObj) {
      throw new Error(`不支持的节点协议配置: ${cfg.protocol}`);
    }

    const cfgPath = path.join(this._tmpDir, `core_${engine}_${localPort}_${Date.now()}.json`);
    fs.writeFileSync(cfgPath, JSON.stringify(cfgObj, null, 2), 'utf8');

    const args = engine === 'sing-box' ? ['run', '-c', cfgPath] : ['run', '-c', cfgPath];
    const child = spawn(binPath, args, {
      cwd: path.dirname(binPath),
      stdio: 'ignore',
      windowsHide: true,
    });

    child.once('exit', () => {
      this._relays.delete(key);
      try { if (fs.existsSync(cfgPath)) fs.unlinkSync(cfgPath); } catch {}
    });

    await waitTcpReady(localPort, 6500);
    const localUrl = `http://127.0.0.1:${localPort}`;
    this._relays.set(key, { child, cfgPath, port: localPort, localUrl, cfg });
    return localUrl;
  }

  async _startNativeNodeRelay(key, cfg) {
    const openTunnel = (tHost, tPort) => {
      if (cfg.protocol === 'socks5') return openSocks5Tunnel(cfg, tHost, tPort);
      if (cfg.protocol === 'socks4') return openSocks4Tunnel(cfg, tHost, tPort);
      return openUpstreamHttpConnectTunnel(cfg, tHost, tPort);
    };

    const server = http.createServer(async (clientReq, clientRes) => {
      try {
        const u = new URL(clientReq.url);
        const tHost = u.hostname;
        const tPort = Number(u.port) || 80;

        if (cfg.protocol === 'http') {
          const headers = { ...clientReq.headers };
          if (cfg.hasAuth) {
            headers['Proxy-Authorization'] = `Basic ${Buffer.from(`${cfg.username}:${cfg.password}`).toString('base64')}`;
          }
          const upReq = http.request(
            {
              host: cfg.host,
              port: cfg.port,
              method: clientReq.method,
              path: clientReq.url,
              headers,
            },
            (upRes) => {
              clientRes.writeHead(upRes.statusCode || 502, upRes.headers);
              upRes.pipe(clientRes);
            }
          );
          upReq.on('error', (e) => {
            if (!clientRes.headersSent) clientRes.writeHead(502);
            clientRes.end(`Proxy Error: ${e.message}`);
          });
          clientReq.pipe(upReq);
        } else {
          const { sock, leftover } = await openTunnel(tHost, tPort);
          const pathAndQuery = (u.pathname || '/') + (u.search || '');
          const hdrLines = [`${clientReq.method} ${pathAndQuery} HTTP/1.1`];
          for (const [hk, hv] of Object.entries(clientReq.headers)) {
            if (hk.toLowerCase().startsWith('proxy-')) continue;
            if (Array.isArray(hv)) hv.forEach((v) => hdrLines.push(`${hk}: ${v}`));
            else if (hv !== undefined) hdrLines.push(`${hk}: ${hv}`);
          }
          sock.write(hdrLines.join('\r\n') + '\r\n\r\n');
          clientReq.pipe(sock);
          if (leftover.length) clientRes.socket.write(leftover);
          sock.pipe(clientRes.socket);
          sock.on('error', () => clientRes.socket?.destroy());
        }
      } catch (err) {
        if (!clientRes.headersSent) clientRes.writeHead(502);
        clientRes.end(`Relay Error: ${err.message}`);
      }
    });

    server.on('connect', async (req, clientSocket, head) => {
      const [tHost, rawPort] = String(req.url || '').split(':');
      const tPort = Number(rawPort) || 443;
      try {
        const { sock, leftover } = await openTunnel(tHost, tPort);
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head && head.length) sock.write(head);
        if (leftover && leftover.length) clientSocket.write(leftover);
        sock.pipe(clientSocket);
        clientSocket.pipe(sock);
        sock.on('error', () => clientSocket.destroy());
        clientSocket.on('error', () => sock.destroy());
      } catch {
        try { clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } catch {}
        clientSocket.destroy();
      }
    });

    const localPort = await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve(server.address().port));
    });

    const localUrl = `http://127.0.0.1:${localPort}`;
    this._relays.set(key, { server, port: localPort, localUrl, cfg });
    return localUrl;
  }

  async closeAll() {
    const entries = Array.from(this._relays.values());
    this._relays.clear();
    await Promise.all(
      entries.map(
        (e) =>
          new Promise((r) => {
            if (e.child) {
              try { e.child.kill(); } catch {}
              try { if (e.cfgPath && fs.existsSync(e.cfgPath)) fs.unlinkSync(e.cfgPath); } catch {}
              return r();
            }
            if (e.server) {
              try { return e.server.close(() => r()); } catch {}
            }
            r();
          })
      )
    );
  }
}

const sharedRelayPool = new LocalProxyRelayPool();

module.exports = {
  SHARE_SCHEMES,
  locateProxyCoreBinary,
  parseShareUri,
  normalizeProxyInput,
  parseProxyLine,
  autoDetectProxyProtocol,
  expandBatchTextLines,
  LocalProxyRelayPool,
  sharedRelayPool,
};
