'use strict';
/**
 * Muse Cockpit — Local AI Agent Auto-Detector & One-Click MCP Connector.
 *
 * Automatically detects installed AI Coding & Desktop Agents on the user's machine
 * (Antigravity, Claude Code, OpenAI Codex, ZCode, WorkBuddy, Cursor, Windsurf,
 * Claude Desktop, VS Code, Cline, Roo Code, Trae, Qoder, Kiro, Gemini CLI, OpenCode, Cherry Studio)
 * and safely injects or removes the `muse-cockpit` MCP configuration without disturbing existing settings.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DEFAULT_GATEWAY_PORT } = require('./gateway-server');

const SERVER_KEY = 'muse-cockpit';
let _cliCache = null;
let _cliCacheAt = 0;

/**
 * Pure in-memory PATH scanner (< 0.5ms per lookup, ZERO child process spawns / Defender overhead!).
 */
function getPathDirectories() {
  const raw = process.env.PATH || process.env.Path || '';
  const dirs = [];
  const seen = new Set();
  for (const part of raw.split(path.delimiter)) {
    const clean = part.trim().replace(/^"+|"+$/g, '');
    if (!clean) continue;
    const key = process.platform === 'win32' ? clean.toLowerCase() : clean;
    if (!seen.has(key) && fs.existsSync(clean)) {
      seen.add(key);
      dirs.push(clean);
    }
  }
  return dirs;
}

function findExecutableInPath(cmdBase, pathDirs = null) {
  const dirs = pathDirs || getPathDirectories();
  const exts =
    process.platform === 'win32'
      ? /\.[a-z0-9]+$/i.test(cmdBase)
        ? ['']
        : ['.exe', '.cmd', '.bat', '.com']
      : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = path.join(dir, cmdBase + ext);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
          return full;
        }
      } catch {}
    }
  }
  return '';
}

function resolveStdioRuntime() {
  const candidates = [];
  if (process.platform === 'win32') {
    const inPath = findExecutableInPath('node.exe');
    if (inPath) candidates.push(inPath);
    candidates.push('C:\\Program Files\\nodejs\\node.exe');
  } else {
    const inPath = findExecutableInPath('node');
    if (inPath) candidates.push(inPath);
    candidates.push('/usr/local/bin/node', '/opt/homebrew/bin/node', '/usr/bin/node');
  }

  for (const c of candidates) {
    if (c && fs.existsSync(c)) {
      return { command: c, args: [getStdioMcpScript()], env: null };
    }
  }
  // Portable zero-Node fallback: run Electron binary itself in pure Node mode!
  return {
    command: process.execPath,
    args: [getStdioMcpScript()],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  };
}

function resolveNodeExecutable() {
  return resolveStdioRuntime().command;
}

function getRepoRoot() {
  return path.resolve(__dirname, '..', '..');
}

function getStdioMcpScript() {
  return path.join(getRepoRoot(), 'src', 'mcp', 'stdio-server.js');
}

function probeCliCommands(forceRescan = false) {
  if (!forceRescan && _cliCache && Date.now() - _cliCacheAt < 60000) {
    return _cliCache;
  }
  const cmds = ['agy', 'claude', 'codex', 'cursor', 'windsurf', 'code', 'gemini', 'opencode', 'trae', 'qoder', 'kiro'];
  const dirs = getPathDirectories();
  const map = {};
  for (const cmd of cmds) {
    const hit = findExecutableInPath(cmd, dirs);
    if (hit) map[cmd] = hit;
  }
  _cliCache = map;
  _cliCacheAt = Date.now();
  return map;
}

function getBackupDir() {
  const custom = (process.env.MUSE_COCKPIT_HOME || '').trim();
  const base = custom ? path.resolve(custom) : path.join(os.homedir(), '.muse-cockpit');
  const dir = path.join(base, 'agent-config-backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function backupFileBeforeEdit(agentId, targetFile) {
  try {
    if (!targetFile || !fs.existsSync(targetFile)) return;
    const raw = fs.readFileSync(targetFile);
    const ext = path.extname(targetFile) || '.bak';
    const snap = path.join(getBackupDir(), `${agentId}-latest${ext}`);
    fs.writeFileSync(snap, raw);
  } catch {}
}

function readJsonStrictOrInit(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('顶层结构不是 JSON 对象');
    }
    return parsed;
  } catch (err) {
    throw new Error(`目标配置文件存在语法错误，已停止写入以保护原文件 (${path.basename(filePath)}: ${err.message})`);
  }
}

function writeJsonAtomic(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.mc-tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    fs.copyFileSync(tmp, filePath);
    try { fs.unlinkSync(tmp); } catch {}
  }
}

function writeSkillFileSafe(skillDir) {
  try {
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), PLUGIN_SKILL_MD, 'utf8');
  } catch {}
}

function removeDirSafe(dirPath) {
  try {
    if (dirPath && fs.existsSync(dirPath)) {
      fs.rmSync(dirPath, { recursive: true, force: true });
    }
  } catch {}
}

function formatTomlString(val) {
  const s = String(val || '');
  if (!s.includes("'") && !/[\r\n]/.test(s)) {
    return `'${s}'`;
  }
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function hasCodexTomlMcp(tomlText) {
  return /^\s*\[mcp_servers\.(?:"muse-cockpit"|'muse-cockpit'|muse-cockpit)\]\s*$/m.test(String(tomlText || ''));
}

function stripCodexTomlMcp(tomlText) {
  const lines = String(tomlText || '').split(/\r?\n/);
  const out = [];
  let skipping = false;
  const targetHeaderRe = /^\s*\[mcp_servers\.(?:"muse-cockpit"|'muse-cockpit'|muse-cockpit)(?:\.[^\]]+)?\]\s*$/;
  const anyHeaderRe = /^\s*\[[^\]]+\]\s*$/;

  for (const line of lines) {
    if (targetHeaderRe.test(line)) {
      skipping = true;
      continue;
    }
    if (skipping && anyHeaderRe.test(line)) {
      skipping = false;
    }
    if (!skipping) {
      out.push(line);
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
}

function buildClientSnippets(gatewayPort = DEFAULT_GATEWAY_PORT) {
  const rt = resolveStdioRuntime();
  const entry = {
    command: rt.command,
    args: rt.args,
    ...(rt.env ? { env: rt.env } : {}),
  };

  const stdioConfig = {
    mcpServers: {
      [SERVER_KEY]: entry,
    },
  };

  const httpConfig = {
    mcpServers: {
      [SERVER_KEY]: {
        url: `http://127.0.0.1:${gatewayPort}/mcp`,
      },
    },
  };

  return {
    nodeExecutable: rt.command,
    stdioScript: rt.args[0],
    gatewayUrl: `http://127.0.0.1:${gatewayPort}/mcp`,
    stdioJson: JSON.stringify(stdioConfig, null, 2),
    streamableHttpJson: JSON.stringify(httpConfig, null, 2),
    claudeCodeCmd: `claude mcp add ${SERVER_KEY} -- "${rt.command}" "${rt.args[0]}"`,
  };
}

const PLUGIN_LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
  <defs>
    <linearGradient id="g1" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#3B82F6"/>
      <stop offset="100%" stop-color="#8B5CF6"/>
    </linearGradient>
    <linearGradient id="g2" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#10B981"/>
      <stop offset="100%" stop-color="#38BDF8"/>
    </linearGradient>
  </defs>
  <rect x="26" y="26" width="204" height="204" rx="44" fill="#0B0F19" stroke="url(#g1)" stroke-width="10"/>
  <rect x="76" y="56" width="122" height="86" rx="14" fill="#131B2E" stroke="#38BDF8" stroke-width="6"/>
  <circle cx="94" cy="72" r="4" fill="#10B981"/>
  <circle cx="108" cy="72" r="4" fill="#38BDF8"/>
  <rect x="54" y="96" width="126" height="96" rx="14" fill="#131B2E" stroke="url(#g2)" stroke-width="7"/>
  <circle cx="72" cy="113" r="4.5" fill="#10B981"/>
  <circle cx="88" cy="113" r="4.5" fill="#F59E0B"/>
  <path d="M76 170 L76 134 L103 156 L117 140 L131 156 L158 134 L158 170" fill="none" stroke="#F8FAFC" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

const PLUGIN_SKILL_MD = `---
name: muse-cockpit-control
description: Inspect and control all 5 Muse Cockpit modules (Accounts & Multi-Open, Protocol Login, Auto-Detect Proxy Network, Structured Muse Conversations, and Window Display) via pure structured JSON MCP resources and tools.
---

# Muse Cockpit — Structured Official Muse Desktop Control Skill

Use the \`muse-cockpit\` MCP server to inspect and operate Official Muse Windows Desktop (\`Muse.Root\`) instances via pure structured JSON data (no screenshot guessing needed):

1. **Read Complete Structured State First**:
   - Call \`muse_get_console_state\` (or read MCP resource \`cockpit://state\`) to inspect all accounts, cryptographically verified login states, auto-detected proxy routes, and chat-ready instances in one structured call.
2. **Accounts & Multi-Open**:
   - \`muse_list_instances\` (supports \`filter: "all" | "saved_login" | "running"\`), \`muse_create_instance\`, \`muse_update_instance\`, \`muse_set_default_account\`, \`muse_launch_instance\`, \`muse_stop_instance\`, and \`muse_window_display\`.
3. **Headless Protocol Login (Password-First + Auto OTP Fallback)**:
   - \`muse_protocol_login\` tries direct encrypted password login first when \`password\` is provided (completes in 1 step if no 2FA), automatically sends email OTP and returns \`status: "otp_required"\` + \`flowId\` when verification is needed, or confirms \`otp_code\` + \`flow_id\` to persist native desktop credentials.
4. **Universal Auto-Detect Proxy Network**:
   - \`muse_proxy_import\` accepts single or multi-line \`ip:port:user:pass\`, \`HTTP/HTTPS/SOCKS5/SOCKS4\`, \`ss://\`, \`vless://\`, \`vmess://\`, \`trojan://\`, \`hy2://\`, \`tuic://\`, or Base64 subscriptions without manual protocol selection, plus \`muse_proxy_list\`, \`muse_proxy_update\`, \`muse_proxy_test\`, and \`muse_proxy_delete\`.
5. **Structured Muse Chat, Local File/Folder Upload & Native Local Computer Agent**:
   - \`muse_send_message\` and \`muse_broadcast_message\` (default \`wait_for_reply: true\`) automatically monitor Muse until completion and return the full reply, OR return \`status: "approval_required"\` with \`pendingButtons\` immediately if Muse pauses on a confirmation prompt (no manual polling needed).
   - \`muse_upload_files\` uploads one or multiple local files (or folders, automatically zipped) directly into one (\`instance_id\`) or multiple (\`instance_ids\`) Muse Desktop instances via privileged CDP file injection so Muse Chat and Muse's built-in browser can immediately access them.
   - \`muse_set_local_agent\` / \`muse_get_local_agent\` enables or isolates native Official Muse Windows Desktop Computer-Use, local filesystem read/write, and script execution permissions per instance.
   - For long-running async tasks (\`wait_for_reply: false\`), call \`muse_wait_events({ instance_ids, mode: "any" | "all" })\` once to wake up immediately on task completion or approval prompts.
`;

function installAntigravityPlugin() {
  const pluginsRoot = path.join(os.homedir(), '.gemini', 'config', 'plugins');
  const targetDir = path.join(pluginsRoot, SERVER_KEY);
  const assetsDir = path.join(targetDir, 'assets');
  const skillDir = path.join(targetDir, 'skills', 'muse-cockpit-control');

  fs.mkdirSync(assetsDir, { recursive: true });
  fs.mkdirSync(skillDir, { recursive: true });

  const rt = resolveStdioRuntime();

  const pluginJson = {
    name: SERVER_KEY,
    displayName: 'Muse Cockpit',
    version: '1.0.0',
    description: 'Muse Windows 桌面端多开管理、账号切换、独立代理与 MCP 控制插件。',
    logo: 'assets/logo.svg',
    suggestedPrompts: [
      '查看当前所有 Muse 桌面窗口的状态和出口 IP，并将窗口左右并排',
      '同时向所有正在运行的 Muse 桌面窗口发送任务并汇总回复',
      '创建一个绑定独立代理的 Muse 新窗口并打开',
    ],
  };

  const mcpConfig = {
    mcpServers: {
      control: {
        command: rt.command,
        args: rt.args,
        ...(rt.env ? { env: rt.env } : {}),
      },
    },
  };

  fs.writeFileSync(path.join(targetDir, 'plugin.json'), JSON.stringify(pluginJson, null, 2), 'utf8');
  fs.writeFileSync(path.join(targetDir, 'mcp_config.json'), JSON.stringify(mcpConfig, null, 2), 'utf8');
  fs.writeFileSync(path.join(assetsDir, 'logo.svg'), PLUGIN_LOGO_SVG, 'utf8');
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), PLUGIN_SKILL_MD, 'utf8');

  return {
    installed: true,
    pluginDir: targetDir,
    nodeExecutable: rt.command,
    stdioScript: rt.args[0],
  };
}

function buildAgentCatalog(forceRescan = false) {
  const home = os.homedir();
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const clis = probeCliCommands(forceRescan);

  const existsAny = (...paths) => paths.find((p) => p && fs.existsSync(p)) || '';
  const makeStdMcpJsonAdapter = ({
    id,
    name,
    mark,
    accent,
    category,
    detectPaths,
    cliName,
    configPath,
    rootKey = 'mcpServers',
    nestedKey = '',
    extraFields = {},
    skillDir = '',
  }) => ({
    id,
    name,
    mark,
    accent,
    category,
    mode: 'auto',
    configPath,
    detect() {
      const hitPath = existsAny(...detectPaths);
      const hitCli = cliName ? clis[cliName] || '' : '';
      return {
        installed: Boolean(hitPath || hitCli || fs.existsSync(configPath)),
        detectedBy: hitPath || hitCli || (fs.existsSync(configPath) ? configPath : ''),
      };
    },
    isConnected() {
      try {
        if (!fs.existsSync(configPath)) return false;
        const j = JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
        const bucket = nestedKey ? j?.[rootKey]?.[nestedKey] : j?.[rootKey];
        const item = bucket?.[SERVER_KEY];
        return Boolean(item && item.disabled !== true);
      } catch {
        return false;
      }
    },
    connect() {
      const rt = resolveStdioRuntime();
      backupFileBeforeEdit(id, configPath);
      const j = readJsonStrictOrInit(configPath);
      if (!j[rootKey] || typeof j[rootKey] !== 'object' || Array.isArray(j[rootKey])) {
        j[rootKey] = {};
      }
      let bucket = j[rootKey];
      if (nestedKey) {
        if (!bucket[nestedKey] || typeof bucket[nestedKey] !== 'object' || Array.isArray(bucket[nestedKey])) {
          bucket[nestedKey] = {};
        }
        bucket = bucket[nestedKey];
      }
      bucket[SERVER_KEY] = {
        ...extraFields,
        command: rt.command,
        args: rt.args,
        ...(rt.env ? { env: rt.env } : {}),
      };
      writeJsonAtomic(configPath, j);
      if (skillDir) writeSkillFileSafe(skillDir);
      return { configPath };
    },
    disconnect() {
      if (fs.existsSync(configPath)) {
        backupFileBeforeEdit(id, configPath);
        const j = readJsonStrictOrInit(configPath);
        const bucket = nestedKey ? j?.[rootKey]?.[nestedKey] : j?.[rootKey];
        if (bucket && typeof bucket === 'object' && SERVER_KEY in bucket) {
          delete bucket[SERVER_KEY];
          writeJsonAtomic(configPath, j);
        }
      }
      if (skillDir) removeDirSafe(skillDir);
      return { configPath };
    },
  });

  const traeCnDir = path.join(appData, 'Trae CN');
  const traeConfigPath = fs.existsSync(traeCnDir)
    ? path.join(traeCnDir, 'User', 'mcp.json')
    : path.join(appData, 'Trae', 'User', 'mcp.json');

  return [
    {
      id: 'antigravity',
      name: 'Antigravity',
      mark: 'AG',
      accent: '#3b82f6',
      category: '桌面与 IDE',
      mode: 'auto',
      configPath: path.join(home, '.gemini', 'config', 'plugins', SERVER_KEY, 'mcp_config.json'),
      detect() {
        const hit = existsAny(
          path.join(home, '.gemini', 'antigravity'),
          path.join(localAppData, 'Programs', 'antigravity')
        ) || clis.agy || '';
        return { installed: Boolean(hit), detectedBy: hit };
      },
      isConnected() {
        return fs.existsSync(path.join(home, '.gemini', 'config', 'plugins', SERVER_KEY, 'mcp_config.json'));
      },
      connect() {
        const res = installAntigravityPlugin();
        return { configPath: path.join(res.pluginDir, 'mcp_config.json') };
      },
      disconnect() {
        const dir = path.join(home, '.gemini', 'config', 'plugins', SERVER_KEY);
        removeDirSafe(dir);
        return { configPath: dir };
      },
    },

    makeStdMcpJsonAdapter({
      id: 'claude-code',
      name: 'Claude Code',
      mark: 'CC',
      accent: '#d97706',
      category: '命令行与 IDE',
      detectPaths: [path.join(home, '.claude.json'), path.join(home, '.claude')],
      cliName: 'claude',
      configPath: path.join(home, '.claude.json'),
      extraFields: { type: 'stdio' },
      skillDir: path.join(home, '.claude', 'skills', 'muse-cockpit-control'),
    }),

    {
      id: 'codex',
      name: 'OpenAI Codex',
      mark: 'CX',
      accent: '#10b981',
      category: '桌面与命令行',
      mode: 'auto',
      configPath: path.join(home, '.codex', 'config.toml'),
      detect() {
        const hit = existsAny(path.join(home, '.codex')) || clis.codex || '';
        return { installed: Boolean(hit), detectedBy: hit };
      },
      isConnected() {
        try {
          const p = path.join(home, '.codex', 'config.toml');
          if (!fs.existsSync(p)) return false;
          return hasCodexTomlMcp(fs.readFileSync(p, 'utf8'));
        } catch {
          return false;
        }
      },
      connect() {
        const p = path.join(home, '.codex', 'config.toml');
        const rt = resolveStdioRuntime();
        backupFileBeforeEdit('codex', p);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        const existing = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
        const cleaned = stripCodexTomlMcp(existing);
        const lines = [
          `[mcp_servers.${SERVER_KEY}]`,
          `command = ${formatTomlString(rt.command)}`,
          `args = [${rt.args.map(formatTomlString).join(', ')}]`,
          `startup_timeout_sec = 120`,
        ];
        if (rt.env) {
          lines.push('', `[mcp_servers.${SERVER_KEY}.env]`);
          for (const [k, v] of Object.entries(rt.env)) {
            lines.push(`${k} = ${formatTomlString(v)}`);
          }
        }
        const nextToml = (cleaned ? cleaned + '\n\n' : '') + lines.join('\n') + '\n';
        fs.writeFileSync(p, nextToml, 'utf8');
        writeSkillFileSafe(path.join(home, '.codex', 'skills', 'muse-cockpit-control'));
        return { configPath: p };
      },
      disconnect() {
        const p = path.join(home, '.codex', 'config.toml');
        if (fs.existsSync(p)) {
          backupFileBeforeEdit('codex', p);
          const cleaned = stripCodexTomlMcp(fs.readFileSync(p, 'utf8'));
          fs.writeFileSync(p, cleaned ? cleaned + '\n' : '', 'utf8');
        }
        removeDirSafe(path.join(home, '.codex', 'skills', 'muse-cockpit-control'));
        return { configPath: p };
      },
    },

    makeStdMcpJsonAdapter({
      id: 'zcode',
      name: 'ZCode',
      mark: 'ZC',
      accent: '#6366f1',
      category: '桌面与命令行',
      detectPaths: [
        path.join(home, '.zcode'),
        path.join(localAppData, 'Programs', 'ZCode'),
        path.join(appData, 'ZCode'),
      ],
      configPath: path.join(home, '.zcode', 'cli', 'config.json'),
      rootKey: 'mcp',
      nestedKey: 'servers',
      extraFields: { type: 'stdio', timeoutMs: 600000 },
      skillDir: path.join(home, '.zcode', 'skills', 'muse-cockpit-control'),
    }),

    makeStdMcpJsonAdapter({
      id: 'workbuddy',
      name: 'WorkBuddy',
      mark: 'WB',
      accent: '#0ea5e9',
      category: '桌面客户端',
      detectPaths: [
        path.join(home, '.workbuddy'),
        path.join(localAppData, 'Programs', 'WorkBuddy'),
      ],
      configPath: path.join(home, '.workbuddy', 'mcp.json'),
      extraFields: { type: 'stdio', timeout: 600, disabled: false },
    }),

    makeStdMcpJsonAdapter({
      id: 'cursor',
      name: 'Cursor',
      mark: 'CU',
      accent: '#38bdf8',
      category: 'AI IDE',
      detectPaths: [
        path.join(home, '.cursor'),
        path.join(appData, 'Cursor'),
        path.join(localAppData, 'Programs', 'cursor'),
      ],
      cliName: 'cursor',
      configPath: path.join(home, '.cursor', 'mcp.json'),
    }),

    makeStdMcpJsonAdapter({
      id: 'windsurf',
      name: 'Windsurf',
      mark: 'WS',
      accent: '#14b8a6',
      category: 'AI IDE',
      detectPaths: [
        path.join(home, '.codeium', 'windsurf'),
        path.join(appData, 'Windsurf'),
        path.join(localAppData, 'Programs', 'Windsurf'),
      ],
      cliName: 'windsurf',
      configPath: path.join(home, '.codeium', 'windsurf', 'mcp_config.json'),
    }),

    makeStdMcpJsonAdapter({
      id: 'claude-desktop',
      name: 'Claude Desktop',
      mark: 'CD',
      accent: '#f59e0b',
      category: '桌面客户端',
      detectPaths: [
        path.join(appData, 'Claude'),
        path.join(localAppData, 'AnthropicClaude'),
      ],
      configPath: path.join(appData, 'Claude', 'claude_desktop_config.json'),
    }),

    makeStdMcpJsonAdapter({
      id: 'vscode',
      name: 'VS Code (Copilot)',
      mark: 'VS',
      accent: '#2563eb',
      category: 'AI IDE',
      detectPaths: [
        path.join(appData, 'Code', 'User'),
        path.join(localAppData, 'Programs', 'Microsoft VS Code'),
      ],
      cliName: 'code',
      configPath: path.join(appData, 'Code', 'User', 'mcp.json'),
      rootKey: 'servers',
      extraFields: { type: 'stdio' },
    }),

    makeStdMcpJsonAdapter({
      id: 'cline',
      name: 'Cline',
      mark: 'CL',
      accent: '#8b5cf6',
      category: 'IDE 扩展',
      detectPaths: [path.join(appData, 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev')],
      configPath: path.join(
        appData,
        'Code',
        'User',
        'globalStorage',
        'saoudrizwan.claude-dev',
        'settings',
        'cline_mcp_settings.json'
      ),
    }),

    makeStdMcpJsonAdapter({
      id: 'roo-code',
      name: 'Roo Code',
      mark: 'RC',
      accent: '#ec4899',
      category: 'IDE 扩展',
      detectPaths: [path.join(appData, 'Code', 'User', 'globalStorage', 'rooveterinaryinc.roo-cline')],
      configPath: path.join(
        appData,
        'Code',
        'User',
        'globalStorage',
        'rooveterinaryinc.roo-cline',
        'settings',
        'mcp_settings.json'
      ),
    }),

    makeStdMcpJsonAdapter({
      id: 'trae',
      name: 'Trae',
      mark: 'TR',
      accent: '#22c55e',
      category: 'AI IDE',
      detectPaths: [traeCnDir, path.join(appData, 'Trae'), path.join(home, '.trae')],
      cliName: 'trae',
      configPath: traeConfigPath,
    }),

    makeStdMcpJsonAdapter({
      id: 'qoder',
      name: 'Qoder',
      mark: 'QD',
      accent: '#06b6d4',
      category: 'AI IDE',
      detectPaths: [path.join(home, '.qoder'), path.join(home, '.qoder-cn'), path.join(appData, 'Qoder')],
      cliName: 'qoder',
      configPath: path.join(home, '.qoder', 'mcp.json'),
    }),

    makeStdMcpJsonAdapter({
      id: 'kiro',
      name: 'Kiro',
      mark: 'KR',
      accent: '#a855f7',
      category: 'AI IDE',
      detectPaths: [path.join(home, '.kiro'), path.join(appData, 'Kiro')],
      cliName: 'kiro',
      configPath: path.join(home, '.kiro', 'settings', 'mcp.json'),
    }),

    makeStdMcpJsonAdapter({
      id: 'gemini-cli',
      name: 'Gemini CLI',
      mark: 'GM',
      accent: '#60a5fa',
      category: '命令行工具',
      detectPaths: [path.join(home, '.gemini', 'settings.json')],
      cliName: 'gemini',
      configPath: path.join(home, '.gemini', 'settings.json'),
    }),

    {
      id: 'opencode',
      name: 'OpenCode',
      mark: 'OC',
      accent: '#94a3b8',
      category: '命令行工具',
      mode: 'auto',
      configPath: path.join(home, '.config', 'opencode', 'opencode.json'),
      detect() {
        const hit = existsAny(path.join(home, '.config', 'opencode'), path.join(home, '.opencode')) || clis.opencode || '';
        return { installed: Boolean(hit), detectedBy: hit };
      },
      isConnected() {
        try {
          const p = path.join(home, '.config', 'opencode', 'opencode.json');
          if (!fs.existsSync(p)) return false;
          const j = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
          return Boolean(j?.mcp?.[SERVER_KEY] && j.mcp[SERVER_KEY].enabled !== false);
        } catch {
          return false;
        }
      },
      connect() {
        const p = path.join(home, '.config', 'opencode', 'opencode.json');
        const rt = resolveStdioRuntime();
        backupFileBeforeEdit('opencode', p);
        const j = readJsonStrictOrInit(p);
        if (!j.mcp || typeof j.mcp !== 'object' || Array.isArray(j.mcp)) j.mcp = {};
        j.mcp[SERVER_KEY] = {
          type: 'local',
          command: [rt.command, ...rt.args],
          ...(rt.env ? { environment: rt.env } : {}),
          enabled: true,
        };
        writeJsonAtomic(p, j);
        return { configPath: p };
      },
      disconnect() {
        const p = path.join(home, '.config', 'opencode', 'opencode.json');
        if (fs.existsSync(p)) {
          backupFileBeforeEdit('opencode', p);
          const j = readJsonStrictOrInit(p);
          if (j.mcp && SERVER_KEY in j.mcp) {
            delete j.mcp[SERVER_KEY];
            writeJsonAtomic(p, j);
          }
        }
        return { configPath: p };
      },
    },

    {
      id: 'cherry-studio',
      name: 'Cherry Studio',
      mark: 'CS',
      accent: '#f43f5e',
      category: '桌面客户端',
      mode: 'copy_assist',
      configPath: path.join(appData, 'CherryStudio'),
      detect() {
        const hit = existsAny(
          path.join(appData, 'CherryStudio'),
          path.join(localAppData, 'Programs', 'Cherry Studio')
        );
        return { installed: Boolean(hit), detectedBy: hit };
      },
      isConnected() {
        return false;
      },
      connect() {
        return { mode: 'copy_assist', configPath: path.join(appData, 'CherryStudio') };
      },
      disconnect() {
        return { mode: 'copy_assist' };
      },
    },
  ];
}

function shortenHomePath(p) {
  if (!p) return '';
  const home = os.homedir();
  if (p.toLowerCase().startsWith(home.toLowerCase())) {
    return '~' + p.slice(home.length).replace(/\\/g, '/');
  }
  return p.replace(/\\/g, '/');
}

function detectInstalledAiAgents(gatewayPort = DEFAULT_GATEWAY_PORT, forceRescan = false) {
  const catalog = buildAgentCatalog(forceRescan);
  const items = catalog.map((item) => {
    const det = item.detect();
    const connected = det.installed ? Boolean(item.isConnected()) : Boolean(item.isConnected());
    const installed = Boolean(det.installed || connected);
    return {
      id: item.id,
      name: item.name,
      mark: item.mark,
      accent: item.accent,
      category: item.category,
      mode: item.mode, // 'auto' | 'copy_assist'
      installed,
      connected,
      configPath: item.configPath,
      shortPath: shortenHomePath(item.configPath),
      detectedBy: det.detectedBy || '',
      gatewayUrl: `http://127.0.0.1:${gatewayPort}/mcp`,
    };
  });

  // Sort: Connected first -> Installed next -> Uninstalled last
  items.sort((a, b) => {
    if (a.installed !== b.installed) return a.installed ? -1 : 1;
    if (a.connected !== b.connected) return a.connected ? -1 : 1;
    return 0;
  });
  return items;
}

function connectAiAgent(agentId, gatewayPort = DEFAULT_GATEWAY_PORT) {
  const catalog = buildAgentCatalog(false);
  const target = catalog.find((x) => x.id === agentId);
  if (!target) throw new Error(`未找到 AI 客户端适配器 '${agentId}'`);
  const res = target.connect(gatewayPort);
  return {
    id: target.id,
    name: target.name,
    mode: target.mode,
    connected: target.mode === 'auto',
    ...res,
  };
}

function disconnectAiAgent(agentId) {
  const catalog = buildAgentCatalog(false);
  const target = catalog.find((x) => x.id === agentId);
  if (!target) throw new Error(`未找到 AI 客户端适配器 '${agentId}'`);
  const res = target.disconnect();
  return {
    id: target.id,
    name: target.name,
    disconnected: true,
    ...res,
  };
}

function connectAllInstalledAgents(gatewayPort = DEFAULT_GATEWAY_PORT) {
  const catalog = buildAgentCatalog(true);
  const connected = [];
  const skipped = [];
  const errors = [];

  for (const item of catalog) {
    const det = item.detect();
    if (!det.installed && !item.isConnected()) continue;
    if (item.mode !== 'auto') {
      skipped.push({ id: item.id, name: item.name, reason: '需在客户端设置页粘贴导入' });
      continue;
    }
    try {
      const r = item.connect(gatewayPort);
      connected.push({ id: item.id, name: item.name, configPath: r.configPath });
    } catch (err) {
      errors.push({ id: item.id, name: item.name, error: err.message });
    }
  }

  return {
    connectedCount: connected.length,
    connected,
    skipped,
    errors,
  };
}

module.exports = {
  buildClientSnippets,
  installAntigravityPlugin,
  detectInstalledAiAgents,
  connectAiAgent,
  disconnectAiAgent,
  connectAllInstalledAgents,
};
