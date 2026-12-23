#!/usr/bin/env node
'use strict';
/**
 * Muse Cockpit CLI — Companion command-line tool (like cockpit-cli & magpie.com).
 */
const { InstanceManager, checkProxyExitIp } = require('../core/instance-manager');
const { ChatController } = require('../core/chat-controller');
const { getRuntimeStatus, buildMultiDesktopRuntime, installFromArchiveOrBundle } = require('../core/runtime-builder');
const { installAntigravityPlugin, buildClientSnippets } = require('../core/client-injector');
const { GatewayServer } = require('../core/gateway-server');

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0] || 'help';

  if (cmd === 'mcp') {
    require('../mcp/stdio-server');
    return;
  }

  const manager = new InstanceManager();
  const chat = new ChatController(manager);

  if (cmd === 'gateway') {
    const port = Number(args[1]) || 18990;
    const gw = new GatewayServer(manager, chat, port);
    const info = await gw.start();
    console.log(JSON.stringify(info, null, 2));
    return;
  }

  let out;
  switch (cmd) {
    case 'runtime':
      out = args.includes('--build') ? buildMultiDesktopRuntime(args.includes('--force')) : getRuntimeStatus();
      break;
    case 'import-installer':
      if (!args[1]) throw new Error('Usage: muse-cockpit import-installer <path-to-.zip-or-.msixbundle>');
      out = installFromArchiveOrBundle(args[1]);
      break;
    case 'list':
      out = await manager.listInstances(!args.includes('--fast'));
      break;
    case 'create': {
      const getOpt = (flag) => {
        const idx = args.indexOf(flag);
        return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : '';
      };
      out = await manager.createInstance({
        name: getOpt('--name') || args[1] || 'Muse-Desktop',
        instanceId: getOpt('--id') || null,
        proxy: getOpt('--proxy'),
        accountLabel: getOpt('--account'),
      });
      break;
    }
    case 'launch':
      if (!args[1]) throw new Error('Usage: muse-cockpit launch <instance_id>');
      out = await manager.launchInstance(args[1], { verifyProxy: !args.includes('--no-verify') });
      break;
    case 'stop':
      if (!args[1]) throw new Error('Usage: muse-cockpit stop <instance_id>');
      out = await manager.stopInstance(args[1]);
      break;
    case 'tile':
      out = await manager.tileWindows(args[1] || 'side_by_side');
      break;
    case 'check-proxy':
      out = checkProxyExitIp(args[1] || '');
      break;
    case 'send':
      if (!args[1] || !args[2]) throw new Error('Usage: muse-cockpit send <instance_id> "<message>"');
      out = await chat.sendMessage(args[1], args.slice(2).join(' '), { waitForReply: !args.includes('--no-wait') });
      break;
    case 'broadcast':
      if (!args[1]) throw new Error('Usage: muse-cockpit broadcast "<message>"');
      out = await chat.broadcastMessage(args.slice(1).join(' '));
      break;
    case 'install-plugin':
      out = installAntigravityPlugin();
      break;
    case 'mcp-config':
      out = buildClientSnippets();
      break;
    default:
      console.log(`Muse Cockpit CLI v1.0.0 — Official Muse Windows Desktop Multi-Instance & MCP Controller

Commands:
  runtime [--build] [--force]       Check or build official Muse Desktop multi-instance runtime
  import-installer <file>           Install official Muse from .zip/.msixbundle and build runtime
  list [--fast]                     List all Official Muse Desktop instances and live session status
  create --name <n> [--proxy <url>] Create a new isolated Muse Desktop instance
  launch <instance_id>              Verify proxy exit IP and launch Official Muse Desktop window
  stop <instance_id>                Stop a running Muse Desktop window
  tile [side_by_side|grid]          Arrange all running Muse Desktop windows neatly
  send <instance_id> "<prompt>"     Send message to a Muse Desktop window and print reply
  broadcast "<prompt>"              Send message concurrently to all running Muse Desktop windows
  gateway [port]                    Start local HTTP REST & Streamable HTTP /mcp gateway (default 18990)
  mcp                               Run stdio MCP server
  install-plugin                    Install/update native Antigravity global plugin
  mcp-config                        Print MCP JSON configs for Claude / Cursor / Antigravity`);
      return;
  }

  console.log(JSON.stringify(out, null, 2));
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err.message }, null, 2));
  process.exit(1);
});
