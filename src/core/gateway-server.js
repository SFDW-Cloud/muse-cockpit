'use strict';
/**
 * Local HTTP API & Streamable HTTP MCP Gateway (Default 127.0.0.1:18990, auto-fallbacks to 18991..19015 if busy).
 * Never hijacks or kills external processes occupying a port.
 */
const fs = require('fs');
const http = require('http');
const path = require('path');
const { MCP_TOOLS, executeMcpTool, handleJsonRpcMessage } = require('../mcp/tools-dispatcher');
const { getRuntimeStatus, getDataHome } = require('./runtime-builder');

const DEFAULT_GATEWAY_PORT = 18990;
const MAX_PORT_OFFSET = 25;

class GatewayServer {
  constructor(manager, chat, preferredPort = DEFAULT_GATEWAY_PORT) {
    this.manager = manager;
    this.chat = chat;
    this.preferredPort = preferredPort;
    this.port = preferredPort;
    this.server = null;
    this.running = false;
    this.eventSeq = 0;
    this.recentEvents = [];

    if (this.manager && typeof this.manager.on === 'function') {
      this.manager.on('mcp_task_event', (ev) => {
        this.eventSeq++;
        this.recentEvents.push({ seq: this.eventSeq, ...ev });
        if (this.recentEvents.length > 60) {
          this.recentEvents.splice(0, this.recentEvents.length - 60);
        }
      });
    }
  }

  _createHttpServer() {
    return http.createServer(async (req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Mcp-Session-Id');

      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        return res.end();
      }

      const readBody = () =>
        new Promise((r, j) => {
          const chunks = [];
          req.on('data', (c) => chunks.push(c));
          req.on('end', () => r(Buffer.concat(chunks).toString('utf8')));
          req.on('error', j);
        });

      const sendJson = (code, obj) => {
        const buf = Buffer.from(JSON.stringify(obj, null, 2), 'utf8');
        res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': buf.length });
        res.end(buf);
      };

      try {
        const urlPath = (req.url || '/').split('?')[0];

        if (urlPath === '/healthz' || urlPath === '/api/health' || (req.method === 'GET' && urlPath === '/api/status')) {
          const instances = await this.manager.listInstances(false);
          return sendJson(200, {
            ok: true,
            service: 'muse-cockpit-gateway',
            port: this.port,
            mcpEndpoint: `http://127.0.0.1:${this.port}/mcp`,
            toolsCount: MCP_TOOLS.length,
            runtime: getRuntimeStatus({ fast: true }),
            instances,
          });
        }

        if (req.method === 'GET' && urlPath === '/api/logs') {
          return sendJson(200, { ok: true, logs: this.manager.getAuditLogs(120) });
        }

        if (req.method === 'GET' && urlPath === '/api/events') {
          const qs = (req.url || '').split('?')[1] || '';
          const m = qs.match(/(?:^|&)since=(\d+)/);
          const since = m ? Number(m[1]) : 0;
          return sendJson(200, {
            ok: true,
            seq: this.eventSeq,
            events: this.recentEvents.filter((e) => e.seq > since),
          });
        }

        if (req.method === 'POST' && urlPath === '/api/tool') {
          const body = JSON.parse((await readBody()) || '{}');
          const out = await executeMcpTool(this.manager, this.chat, 'http-rest', body.tool, body.args || {});
          return sendJson(200, { ok: true, result: out });
        }

        if (urlPath === '/mcp') {
          if (req.method === 'GET') {
            return sendJson(200, {
              name: 'muse-cockpit',
              transport: 'streamable-http',
              port: this.port,
              tools: MCP_TOOLS.map((t) => t.name),
            });
          }
          if (req.method === 'POST') {
            const raw = await readBody();
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
              const replies = [];
              for (const item of parsed) {
                const rep = await handleJsonRpcMessage(this.manager, this.chat, 'http-mcp', item);
                if (rep) replies.push(rep);
              }
              if (!replies.length) {
                res.writeHead(202);
                return res.end();
              }
              return sendJson(200, replies);
            }
            const reply = await handleJsonRpcMessage(this.manager, this.chat, 'http-mcp', parsed);
            if (!reply) {
              res.writeHead(202);
              return res.end();
            }
            return sendJson(200, reply);
          }
        }

        sendJson(404, { ok: false, error: `Not found: ${urlPath}` });
      } catch (err) {
        sendJson(500, { ok: false, error: err.message });
      }
    });
  }

  _tryListenPort(candidatePort) {
    return new Promise((resolve) => {
      const srv = this._createHttpServer();
      srv.once('error', (err) => {
        try { srv.close(); } catch {}
        resolve({ ok: false, code: err.code, error: err.message });
      });
      srv.listen(candidatePort, '127.0.0.1', () => {
        resolve({ ok: true, srv, port: candidatePort });
      });
    });
  }

  async start() {
    if (this.running) return { running: true, port: this.port, url: `http://127.0.0.1:${this.port}/mcp` };

    for (let offset = 0; offset <= MAX_PORT_OFFSET; offset++) {
      const candidate = this.preferredPort + offset;
      const attempt = await this._tryListenPort(candidate);
      if (attempt.ok) {
        this.server = attempt.srv;
        this.port = attempt.port;
        this.running = true;
        try {
          const portFile = path.join(getDataHome(), 'gateway-port.json');
          fs.writeFileSync(
            portFile,
            JSON.stringify({ port: this.port, pid: process.pid, updatedAt: new Date().toISOString() }, null, 2),
            'utf8'
          );
        } catch {}
        if (offset > 0) {
          this.manager.recordStructuredLog({
            source: 'system',
            action: 'gateway:port_avoidance',
            category: 'system',
            ok: true,
            summary: `默认服务端口 ${this.preferredPort} 已被其他程序使用，已自动顺延切换至空闲端口 ${this.port}（未影响原有程序）`,
            request: { preferredPort: this.preferredPort },
            response: { activePort: this.port },
          });
        }
        return {
          running: true,
          port: this.port,
          relocated: offset > 0,
          url: `http://127.0.0.1:${this.port}/mcp`,
        };
      }
      if (attempt.code !== 'EADDRINUSE' && attempt.code !== 'EACCES') {
        return { running: false, port: candidate, error: attempt.error };
      }
    }
    return { running: false, port: this.preferredPort, error: '未找到可用的本地网关端口' };
  }

  stop() {
    return new Promise((resolve) => {
      if (!this.server) return resolve();
      this.server.close(() => {
        this.running = false;
        this.server = null;
        resolve();
      });
    });
  }
}

module.exports = { GatewayServer, DEFAULT_GATEWAY_PORT };
