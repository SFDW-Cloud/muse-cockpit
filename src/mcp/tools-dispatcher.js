'use strict';
/**
 * Muse Cockpit — AI-Native Structured MCP Dispatcher (Resources + Modular JSON Tools).
 *
 * Exposes all 5 console modules (1. Accounts & Multi-Open, 2. Protocol Login, 3. Proxy Network,
 * 4. Muse Chat & Control, 5. Service & Audit Logs) via pure structured JSON resources & tools
 * (zero screenshot-parsing hacks required), so any connected AI model can accurately inspect state
 * and execute operations identically to a human operator.
 */
const {
  getRuntimeStatus,
  buildMultiDesktopRuntime,
} = require('../core/runtime-builder');
const { checkProxyExitIp, checkProxyExitIpAsync } = require('../core/instance-manager');

const MCP_SERVER_INSTRUCTIONS =
  'Muse Cockpit controls genuine Official Muse Windows Desktop (Muse.Root) instances via pure structured JSON data. ' +
  'Start by calling `muse_get_console_state` (or reading resource `cockpit://state`) to inspect all console modules: ' +
  '(1) Accounts & Multi-Open (verified login states, default account, proxy bindings, real public exit IPs), ' +
  '(2) Protocol Login (`muse_protocol_login` tries password login first and automatically falls back to email OTP if 2FA/verification is required), ' +
  '(3) Proxy Network (auto-detected HTTP/HTTPS/SOCKS5/SOCKS4/SS/VLESS/VMess/Trojan/Hy2 proxies), ' +
  '(4) Muse Chat, File Upload & Local Computer Agent (`muse_send_message` / `muse_broadcast_message` / `muse_upload_files` send prompts or local files/folders and automatically return completed replies or approval prompts; `muse_set_local_agent` toggles native Muse Desktop Computer-Use, local file read/write, and script permissions per instance).';

const MCP_RESOURCES = [
  {
    uri: 'cockpit://state',
    name: 'Muse Cockpit Full Structured State',
    description: 'Complete structured JSON state across all 5 console modules (accounts, protocol login, proxies, ready chat sessions, logs).',
    mimeType: 'application/json',
  },
  {
    uri: 'cockpit://accounts',
    name: 'Accounts & Multi-Open Instances',
    description: 'Structured list of all Muse Desktop accounts with cryptographically verified login status, proxy bindings, and window modes.',
    mimeType: 'application/json',
  },
  {
    uri: 'cockpit://proxies',
    name: 'Proxy Network Routes',
    description: 'Structured list of all configured proxy routes, auto-detected protocols, exit IPs, and latencies.',
    mimeType: 'application/json',
  },
  {
    uri: 'cockpit://guide',
    name: 'AI Structured Operation Guide',
    description: 'Actionable mapping from each console module capability to exact MCP tool names and structured JSON arguments.',
    mimeType: 'application/json',
  },
];

const MCP_TOOLS = [
  // ==================== Module 0: Structured Console State ====================
  {
    name: 'muse_get_console_state',
    description:
      'Recommended first call for any AI. Returns the complete structured JSON state of all 5 Muse Cockpit modules (Accounts & Multi-Open, Protocol Login, Proxy Network, Chat-Ready Instances, and Audit Logs) plus a clear tool guide.',
    inputSchema: {
      type: 'object',
      properties: {
        include_live_session_probe: {
          type: 'boolean',
          default: true,
          description: 'Probe live running Muse Desktop instances for composer readiness and VM session.',
        },
      },
    },
  },

  // ==================== Module 1: Accounts & Multi-Open ====================
  {
    name: 'muse_list_instances',
    description: 'List all Muse Desktop accounts/instances with cryptographically verified login state (`signed_in`, `saved_ready`, `welcome_sign_in`, `stopped`), default flag, proxy, exit IP, and window mode (`hidden`, `embedded`, `desktop`).',
    inputSchema: {
      type: 'object',
      properties: {
        filter: {
          type: 'string',
          enum: ['all', 'saved_login', 'running'],
          default: 'all',
          description: 'Filter accounts just like the top cards in Accounts & Multi-Open.',
        },
        probe_live: { type: 'boolean', default: true },
      },
    },
  },
  {
    name: 'muse_create_instance',
    description: 'Create a new isolated Official Muse Windows Desktop account entry with its own data folder and optional proxy.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Display name, e.g. "主力工作号-01"' },
        instance_id: { type: 'string', description: 'Optional custom slug ID' },
        proxy: { type: 'string', description: 'Optional proxy URL or share link (http/socks5/ss/vless/vmess/ip:port:user:pass)' },
        account_label: { type: 'string', description: 'Account email label' },
      },
      required: ['name'],
    },
  },
  {
    name: 'muse_update_instance',
    description: 'Update an account display name, email label, or bound proxy route.',
    inputSchema: {
      type: 'object',
      properties: {
        instance_id: { type: 'string' },
        name: { type: 'string' },
        proxy: { type: 'string' },
        account_label: { type: 'string' },
      },
      required: ['instance_id'],
    },
  },
  {
    name: 'muse_set_default_account',
    description: 'Set a saved signed-in account as the default Muse Desktop account (and optionally launch it).',
    inputSchema: {
      type: 'object',
      properties: {
        instance_id: { type: 'string' },
        launch_window: { type: 'boolean', default: false },
      },
      required: ['instance_id'],
    },
  },
  {
    name: 'muse_delete_instance',
    description: 'Stop and delete a Muse Desktop account instance.',
    inputSchema: {
      type: 'object',
      properties: {
        instance_id: { type: 'string' },
        remove_data: { type: 'boolean', default: true },
      },
      required: ['instance_id'],
    },
  },
  {
    name: 'muse_launch_instance',
    description: 'Verify bound proxy exit IP (fail-closed) and start the Official Muse Windows Desktop instance (runs silently in background by default, or pops out as standalone desktop window if `show_desktop_window` is true).',
    inputSchema: {
      type: 'object',
      properties: {
        instance_id: { type: 'string' },
        verify_proxy: { type: 'boolean', default: true },
        show_desktop_window: { type: 'boolean', default: false },
      },
      required: ['instance_id'],
    },
  },
  {
    name: 'muse_stop_instance',
    description: 'Stop a running Muse Desktop instance.',
    inputSchema: {
      type: 'object',
      properties: {
        instance_id: { type: 'string' },
      },
      required: ['instance_id'],
    },
  },
  {
    name: 'muse_window_display',
    description: 'Control native window display mode: `popup` (show standalone desktop window), `hide` (hide to silent background), `hide_all` (hide all running windows to background), `tile_side_by_side`, or `tile_grid`.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['popup', 'hide', 'hide_all', 'tile_side_by_side', 'tile_grid'],
        },
        instance_id: { type: 'string', description: 'Required for `popup` and `hide`' },
      },
      required: ['mode'],
    },
  },
  {
    name: 'muse_tile_windows',
    description: 'Pop out and tile all running Official Muse Desktop windows side-by-side or in a 2x2 grid.',
    inputSchema: {
      type: 'object',
      properties: {
        layout: { type: 'string', enum: ['side_by_side', 'grid'], default: 'side_by_side' },
      },
    },
  },
  {
    name: 'muse_focus_window',
    description: 'Pop out and bring a specific Muse Desktop window to the foreground.',
    inputSchema: {
      type: 'object',
      properties: {
        instance_id: { type: 'string' },
      },
      required: ['instance_id'],
    },
  },

  // ==================== Module 2: Protocol Login (Password-First + Auto OTP Fallback) ====================
  {
    name: 'muse_protocol_login',
    description:
      'Recommended smart headless protocol login: tries direct encrypted password login first if `password` is provided (completes in 1 step if no 2FA/checkpoint); automatically dispatches email OTP and returns `status: "otp_required"` + `flowId` if 2FA or verification code is needed; or confirms `otp_code` + `flow_id` to persist native desktop auth.',
    inputSchema: {
      type: 'object',
      properties: {
        email: { type: 'string', description: 'Account email address' },
        password: { type: 'string', description: 'Optional account password (tried first before OTP fallback)' },
        flow_id: { type: 'string', description: 'Returned `flowId` when confirming a 6-digit email OTP' },
        otp_code: { type: 'string', description: '6-digit email verification code when confirming OTP' },
        proxy: { type: 'string', description: 'Optional bound proxy URL or share link (empty for local direct)' },
        name: { type: 'string', description: 'Optional display name for the saved account' },
        instance_id: { type: 'string', description: 'Optional target instance ID' },
        auto_launch: { type: 'boolean', default: true },
      },
    },
  },
  {
    name: 'muse_protocol_send_otp',
    description: 'Headless pure-HTTP protocol login step 1: request a 6-digit email verification code via optional proxy without opening any browser or UI window. Returns `flowId`.',
    inputSchema: {
      type: 'object',
      properties: {
        email: { type: 'string' },
        proxy: { type: 'string', description: 'Optional proxy URL or share link' },
      },
      required: ['email'],
    },
  },
  {
    name: 'muse_protocol_confirm_otp',
    description: 'Headless pure-HTTP protocol login step 2: confirm 6-digit `otp_code` with `flow_id`, directly persist encrypted native desktop auth tokens (`abraToken` + `frlToken`), save account, and optionally launch.',
    inputSchema: {
      type: 'object',
      properties: {
        flow_id: { type: 'string' },
        otp_code: { type: 'string' },
        name: { type: 'string' },
        instance_id: { type: 'string' },
        auto_launch: { type: 'boolean', default: true },
      },
      required: ['flow_id', 'otp_code'],
    },
  },
  {
    name: 'muse_native_auth',
    description: 'Drive or inspect the in-window native sign-in flow of a running Muse Desktop instance.',
    inputSchema: {
      type: 'object',
      properties: {
        instance_id: { type: 'string' },
        command: {
          type: 'string',
          enum: [
            'status',
            'start_login',
            'submit_email',
            'submit_otp',
            'use_password',
            'submit_password',
            'select_account',
            'dismiss_first_run',
          ],
          default: 'status',
        },
        value: { type: 'string' },
      },
      required: ['instance_id'],
    },
  },

  // ==================== Module 3: Proxy Network (Dedicated Zero-Config Tools) ====================
  {
    name: 'muse_proxy_list',
    description: 'List all proxy routes in the Proxy Network module with auto-detected protocol, endpoint, auth status, last exit IP/country, and latency.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'muse_proxy_import',
    description:
      'Add a single proxy or batch-import multiple proxies (one per line or Base64 subscription) with ZERO manual protocol selection. Automatically detects raw `ip:port:user:pass`, `ip:port`, `http://`, `https://`, `socks5://`, `socks4://`, `ss://`, `vless://`, `vmess://`, `trojan://`, `hy2://`, and `tuic://`.',
    inputSchema: {
      type: 'object',
      properties: {
        proxies_text: {
          type: 'string',
          description: 'Single line or multi-line proxy list / share links / Base64 subscription (or structured `ip:port:user:pass`).',
        },
        name: { type: 'string', description: 'Optional alias when importing a single proxy' },
        auto_test: { type: 'boolean', default: true, description: 'Automatically test exit IP after import' },
      },
      required: ['proxies_text'],
    },
  },
  {
    name: 'muse_proxy_update',
    description: 'Update an existing proxy route (alias, host/link, port, username, password) and cascade changes to bound accounts.',
    inputSchema: {
      type: 'object',
      properties: {
        proxy_id: { type: 'string' },
        name: { type: 'string' },
        host: { type: 'string', description: 'Host IP/domain or full share link' },
        port: { type: 'integer' },
        username: { type: 'string' },
        password: { type: 'string' },
      },
      required: ['proxy_id'],
    },
  },
  {
    name: 'muse_proxy_delete',
    description: 'Delete a proxy route by `proxy_id`.',
    inputSchema: {
      type: 'object',
      properties: {
        proxy_id: { type: 'string' },
      },
      required: ['proxy_id'],
    },
  },
  {
    name: 'muse_proxy_test',
    description: 'Test real outbound public IP, country, and latency for one proxy (`proxy_id`) or all proxies (`test_all: true`).',
    inputSchema: {
      type: 'object',
      properties: {
        proxy_id: { type: 'string' },
        test_all: { type: 'boolean', default: false },
      },
    },
  },
  {
    name: 'muse_check_proxy',
    description: 'Verify outbound public IP and country of a specific account instance or raw proxy string.',
    inputSchema: {
      type: 'object',
      properties: {
        instance_id: { type: 'string' },
        proxy_url: { type: 'string' },
      },
    },
  },

  // ==================== Module 4: Structured Muse Chat & Interaction ====================
  {
    name: 'muse_get_session',
    description: 'Get live structured session readiness (`loggedIn`, `hasComposer`, `isGenerating`, `vmId`, `exitIp`) of a running Muse Desktop instance.',
    inputSchema: {
      type: 'object',
      properties: {
        instance_id: { type: 'string' },
      },
      required: ['instance_id'],
    },
  },
  {
    name: 'muse_send_message',
    description:
      'Send a task or message to a running Muse Desktop instance. When `wait_for_reply` is true (default), Muse Cockpit automatically monitors generation and immediately returns `{ status: "completed", reply }` when done, OR returns `{ status: "approval_required", pendingButtons }` immediately if Muse pauses on a confirmation button (no polling needed). When `wait_for_reply` is false, dispatches asynchronously so you can await completion via `muse_wait_events`.',
    inputSchema: {
      type: 'object',
      properties: {
        instance_id: { type: 'string' },
        message: { type: 'string' },
        wait_for_reply: { type: 'boolean', default: true },
        timeout_sec: { type: 'integer', default: 120 },
      },
      required: ['instance_id', 'message'],
    },
  },
  {
    name: 'muse_broadcast_message',
    description:
      'Send a task concurrently to multiple running Muse Desktop instances. Automatically returns replies (or `approval_required` prompts) when `wait_for_reply` is true, or dispatches asynchronously for `muse_wait_events` when `wait_for_reply` is false.',
    inputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string' },
        instance_ids: { type: 'array', items: { type: 'string' } },
        wait_for_reply: { type: 'boolean', default: true },
        timeout_sec: { type: 'integer', default: 120 },
      },
      required: ['message'],
    },
  },
  {
    name: 'muse_wait_events',
    description:
      'Zero-polling multi-instance async event waiter. After dispatching long-running tasks with `wait_for_reply: false` (or clicking an approval button), call `muse_wait_events` once: Muse Cockpit monitors all target windows in the background and wakes you up immediately the moment `any` (or `all`) Muse instance completes its task (`task_completed` with full reply) or pauses on an approval button (`approval_required` with `pendingButtons`).',
    inputSchema: {
      type: 'object',
      properties: {
        instance_ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'Target instance IDs to watch (defaults to active async task instances or all running instances).',
        },
        mode: {
          type: 'string',
          enum: ['any', 'all'],
          default: 'any',
          description: '`any` wakes immediately when the first window finishes or needs approval; `all` waits for all targets.',
        },
        timeout_sec: { type: 'integer', default: 180 },
      },
    },
  },
  {
    name: 'muse_read_conversation',
    description: 'Read structured conversation turns (`[{ role: "user"|"assistant", text }]`) and actionable button labels from a Muse Desktop instance.',
    inputSchema: {
      type: 'object',
      properties: {
        instance_id: { type: 'string' },
        limit: { type: 'integer', default: 15 },
      },
      required: ['instance_id'],
    },
  },
  {
    name: 'muse_new_chat',
    description: 'Start a fresh chat thread inside a running Muse Desktop instance.',
    inputSchema: {
      type: 'object',
      properties: {
        instance_id: { type: 'string' },
      },
      required: ['instance_id'],
    },
  },
  {
    name: 'muse_click_button',
    description: 'Click an actionable UI button (such as Allow, Confirm, Retry) inside a running Muse Desktop instance by text label.',
    inputSchema: {
      type: 'object',
      properties: {
        instance_id: { type: 'string' },
        button_text: { type: 'string' },
      },
      required: ['instance_id', 'button_text'],
    },
  },

  // ==================== Additional / Backward-Compatible Utilities ====================
  {
    name: 'muse_manage_proxies',
    description: 'Unified proxy management alias (`list`, `add`, `update`, `import_batch`, `test`, `delete`).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'update', 'import_batch', 'test', 'delete'], default: 'list' },
        proxy_id: { type: 'string' },
        name: { type: 'string' },
        protocol: { type: 'string' },
        host: { type: 'string' },
        port: { type: 'integer' },
        username: { type: 'string' },
        password: { type: 'string' },
        raw_text: { type: 'string' },
      },
    },
  },
  {
    name: 'muse_runtime_status',
    description: 'Check built-in Official Muse Windows Desktop runtime version and readiness.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'muse_build_runtime',
    description: 'Verify or rebuild the Official Muse Windows Desktop multi-instance runtime.',
    inputSchema: {
      type: 'object',
      properties: { force_rebuild: { type: 'boolean', default: false } },
    },
  },
  {
    name: 'muse_list_snapshots',
    description: 'List saved account backups.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'muse_save_snapshot',
    description: 'Create an explicit backup snapshot of an instance.',
    inputSchema: {
      type: 'object',
      properties: {
        instance_id: { type: 'string' },
        label: { type: 'string' },
        email: { type: 'string' },
      },
      required: ['instance_id', 'label'],
    },
  },
  {
    name: 'muse_apply_snapshot',
    description: 'Restore a saved backup snapshot into an instance.',
    inputSchema: {
      type: 'object',
      properties: {
        snapshot_id: { type: 'string' },
        instance_id: { type: 'string' },
      },
      required: ['snapshot_id', 'instance_id'],
    },
  },
  {
    name: 'muse_screenshot',
    description: 'Capture a PNG diagnostic snapshot of a running Muse Desktop window to disk if visual diagnostics are explicitly requested.',
    inputSchema: {
      type: 'object',
      properties: {
        instance_id: { type: 'string' },
        save_path: { type: 'string' },
      },
      required: ['instance_id'],
    },
  },
  {
    name: 'muse_remote_input',
    description: 'Dispatch low-level input event into a running Muse Desktop WebView.',
    inputSchema: {
      type: 'object',
      properties: {
        instance_id: { type: 'string' },
        type: { type: 'string', enum: ['click', 'dblclick', 'wheel', 'key', 'text'], default: 'click' },
        norm_x: { type: 'number' },
        norm_y: { type: 'number' },
        button: { type: 'string', enum: ['left', 'right'], default: 'left' },
        delta_x: { type: 'number' },
        delta_y: { type: 'number' },
        key: { type: 'string' },
        text: { type: 'string' },
      },
      required: ['instance_id', 'type'],
    },
  },
  {
    name: 'muse_upload_files',
    description:
      'Upload one or multiple local files (or local directories, which are automatically zipped) directly into one Muse Desktop instance (`instance_id`) or broadcast to multiple instances (`instance_ids`) via privileged Chromium CDP file injection. Once uploaded, files are immediately accessible inside both Muse Chat and Muse\'s built-in browser/VM workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        instance_id: {
          type: 'string',
          description: 'Target Muse Desktop instance ID for single-instance upload.',
        },
        instance_ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of target instance IDs for batch multi-instance file upload.',
        },
        file_paths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Absolute local file or directory paths on this computer to upload.',
        },
        message: {
          type: 'string',
          default: '',
          description: 'Optional instruction/prompt sent together with the uploaded file(s).',
        },
        auto_send: {
          type: 'boolean',
          default: true,
          description: 'If true (default), submits the attachment(s) immediately; if false, stages them in the chat composer for manual review.',
        },
        wait_for_reply: {
          type: 'boolean',
          default: true,
          description: 'Wait and return Muse\'s reply after processing the uploaded file(s). Set false for async dispatch with `muse_wait_events`.',
        },
        timeout_sec: {
          type: 'integer',
          default: 120,
        },
      },
      required: ['file_paths'],
    },
  },
  {
    name: 'muse_set_local_agent',
    description:
      'Enable or disable native Official Muse Windows Desktop local computer control (Computer Use), local filesystem read/write, and local script execution permissions for a specific Muse instance (persisted to disk & hot-pushed to running window).',
    inputSchema: {
      type: 'object',
      properties: {
        instance_id: { type: 'string', description: 'Target Muse Desktop instance ID.' },
        enabled: {
          type: 'boolean',
          description: 'True to grant local computer control & local file read/write Agent permissions; false to isolate in cloud-only sandbox.',
        },
        computer_control: { type: 'boolean', default: true },
        files_read: { type: 'boolean', default: true },
        files_write: { type: 'boolean', default: true },
        scripts: { type: 'boolean', default: true },
      },
      required: ['instance_id', 'enabled'],
    },
  },
  {
    name: 'muse_get_local_agent',
    description: 'Inspect current native local computer control & local file Agent permission flags for a Muse Desktop instance.',
    inputSchema: {
      type: 'object',
      properties: {
        instance_id: { type: 'string' },
      },
      required: ['instance_id'],
    },
  },
];

function buildAiOperationGuide() {
  return {
    accounts_and_multi_open: {
      inspect: 'muse_list_instances({ filter: "all" | "saved_login" | "running" })',
      create: 'muse_create_instance({ name, proxy, account_label })',
      start_or_stop: 'muse_launch_instance({ instance_id }) / muse_stop_instance({ instance_id })',
      switch_default: 'muse_set_default_account({ instance_id })',
      window_mode: 'muse_window_display({ mode: "popup" | "hide" | "hide_all" | "tile_side_by_side", instance_id })',
      local_computer_agent_permissions: 'muse_set_local_agent({ instance_id, enabled: true | false }) / muse_get_local_agent({ instance_id })',
    },
    protocol_login: {
      password_first_smart_login: 'muse_protocol_login({ email, password, proxy, name, auto_launch: true }) -> logs in directly if password passes, or auto-sends OTP and returns flowId if 2FA needed',
      step_1_send_code: 'muse_protocol_send_otp({ email, proxy }) -> returns flowId',
      step_2_confirm_code: 'muse_protocol_confirm_otp({ flow_id, otp_code, name, auto_launch: true }) -> persists native auth & starts',
    },
    proxy_network: {
      list: 'muse_proxy_list({})',
      import_single_or_batch: 'muse_proxy_import({ proxies_text, auto_test: true }) (auto-detects ip:port:user:pass, HTTP, SOCKS5, SS, VLESS, VMess, Trojan, Hy2)',
      update: 'muse_proxy_update({ proxy_id, name, host, port, username, password })',
      test: 'muse_proxy_test({ proxy_id }) or muse_proxy_test({ test_all: true })',
      delete: 'muse_proxy_delete({ proxy_id })',
    },
    chat_with_muse: {
      single_turn_auto_return: 'muse_send_message({ instance_id, message, wait_for_reply: true }) -> auto-returns completed reply or approval_required prompt',
      upload_local_files_or_folders: 'muse_upload_files({ instance_id, file_paths: ["C:/path/file.png"], message: "...", wait_for_reply: true }) (or pass instance_ids for batch upload)',
      multi_account_broadcast: 'muse_broadcast_message({ message, instance_ids, wait_for_reply: true })',
      async_long_task_wakeup: 'muse_send_message(..., { wait_for_reply: false }) -> muse_wait_events({ instance_ids, mode: "any" | "all" })',
      read_history: 'muse_read_conversation({ instance_id, limit: 15 })',
      new_thread: 'muse_new_chat({ instance_id })',
      click_action_button: 'muse_click_button({ instance_id, button_text })',
    },
  };
}

async function buildStructuredConsoleState(manager, includeLiveProbe = true) {
  const instances = await manager.listInstances(includeLiveProbe);
  const proxies = manager.listProxies();
  const runtime = getRuntimeStatus({ fast: true });
  const pendingFlows = Array.from(manager._pendingProtocolFlows.values()).map((f) => ({
    flowId: f.flowId,
    email: f.email,
    proxy: f.proxy || 'DIRECT',
    createdAt: new Date(f.createdAt).toISOString(),
  }));

  const savedLoginAccounts = instances.filter((i) => i.hasSavedAuth || i.authState === 'signed_in');
  const runningAccounts = instances.filter((i) => i.running);
  const chatReadyAccounts = instances.filter((i) => i.running && i.authState === 'signed_in');

  return {
    accounts_and_multi_open: {
      summary: {
        total_accounts: instances.length,
        verified_saved_logins: savedLoginAccounts.length,
        running_instances: runningAccounts.length,
        default_account_id: (instances.find((i) => i.isDefault) || {}).id || null,
      },
      accounts: instances.map((i) => ({
        id: i.id,
        name: i.name,
        email: i.accountLabel || '',
        userId: i.userId || '',
        vmId: i.vmId || '',
        isDefault: Boolean(i.isDefault),
        running: Boolean(i.running),
        verifiedLogin: Boolean(i.hasSavedAuth || i.authState === 'signed_in'),
        authState: i.authState,
        hasChatComposer: Boolean(i.hasComposer),
        windowMode: i.windowMode || 'hidden',
        proxy: i.proxy || 'DIRECT',
        exitIp: i.lastExitIp || '',
        exitCountry: i.lastExitLoc || '',
        localAgentEnabled: Boolean(i.localAgentEnabled),
      })),
    },
    protocol_login: {
      pending_otp_flows: pendingFlows,
    },
    proxy_network: {
      total_routes: proxies.length,
      routes: proxies.map((p) => ({
        id: p.id,
        name: p.name,
        detectedProtocol: p.protocol,
        endpoint: p.displayEndpoint,
        hasAuth: Boolean(p.hasAuth),
        healthy: p.healthy,
        exitIp: p.lastIp || '',
        exitCountry: p.lastLoc || '',
        latencyMs: p.latencyMs,
        proxyUrl: p.url,
      })),
    },
    chat_and_control: {
      ready_instance_ids: chatReadyAccounts.map((i) => i.id),
      ready_count: chatReadyAccounts.length,
    },
    service_and_runtime: {
      runtimeReady: Boolean(runtime.ready),
      museDesktopVersion: runtime.meta?.sourceVersion || '6.39.200.0',
      registeredToolCount: MCP_TOOLS.length,
      recentOperations: manager.getAuditLogs(10),
    },
    tool_guide: buildAiOperationGuide(),
  };
}

async function executeMcpTool(manager, chat, sourceTag, toolName, args = {}) {
  const startedAt = Date.now();
  try {
    const out = await _executeMcpToolCore(manager, chat, toolName, args);
    manager.recordStructuredLog({
      source: sourceTag,
      action: toolName,
      ok: true,
      durationMs: Date.now() - startedAt,
      request: args,
      response: out,
    });
    return out;
  } catch (err) {
    manager.recordStructuredLog({
      source: sourceTag,
      action: toolName,
      ok: false,
      durationMs: Date.now() - startedAt,
      request: args,
      error: err.message || String(err),
    });
    throw err;
  }
}

async function _executeMcpToolCore(manager, chat, toolName, args = {}) {
  switch (toolName) {
    case 'muse_get_console_state':
      return buildStructuredConsoleState(manager, args.include_live_session_probe !== false);

    case 'muse_runtime_status':
      return getRuntimeStatus();
    case 'muse_build_runtime':
      return buildMultiDesktopRuntime(Boolean(args.force_rebuild));

    case 'muse_list_instances': {
      const all = await manager.listInstances(args.probe_live !== false);
      if (args.filter === 'saved_login') {
        return all.filter((i) => i.hasSavedAuth || i.authState === 'signed_in');
      }
      if (args.filter === 'running') {
        return all.filter((i) => i.running);
      }
      return all;
    }
    case 'muse_create_instance':
      return manager.createInstance({
        name: args.name,
        instanceId: args.instance_id || null,
        proxy: args.proxy || '',
        accountLabel: args.account_label || '',
      });
    case 'muse_update_instance':
      return manager.updateInstance(args.instance_id, {
        name: args.name,
        proxy: args.proxy,
        accountLabel: args.account_label,
      });
    case 'muse_set_default_account':
      return manager.setDefaultAccount(args.instance_id, { launchWindow: Boolean(args.launch_window) });
    case 'muse_delete_instance':
      return manager.deleteInstance(args.instance_id, args.remove_data !== false);
    case 'muse_launch_instance':
      return manager.launchInstance(args.instance_id, {
        verifyProxy: args.verify_proxy !== false,
        showDesktopWindow: Boolean(args.show_desktop_window),
      });
    case 'muse_stop_instance':
      return manager.stopInstance(args.instance_id);

    case 'muse_window_display': {
      const mode = args.mode;
      if (mode === 'popup') return manager.setDesktopWindowVisible(args.instance_id, true);
      if (mode === 'hide') return manager.setDesktopWindowVisible(args.instance_id, false);
      if (mode === 'hide_all') return manager.hideAllToBackground();
      if (mode === 'tile_side_by_side') return manager.tileWindows('side_by_side');
      if (mode === 'tile_grid') return manager.tileWindows('grid');
      throw new Error(`Unsupported window mode: ${mode}`);
    }
    case 'muse_tile_windows':
      return manager.tileWindows(args.layout || 'side_by_side');
    case 'muse_focus_window':
      return manager.focusWindow(args.instance_id);

    // Protocol Login
    case 'muse_protocol_login':
      return manager.protocolLogin({
        email: args.email || '',
        password: args.password || '',
        otpCode: args.otp_code || '',
        flowId: args.flow_id || '',
        proxy: args.proxy || '',
        name: args.name || '',
        instanceId: args.instance_id || '',
        autoLaunch: args.auto_launch !== false,
      });
    case 'muse_protocol_send_otp':
      return manager.protocolSendOtp({ email: args.email, proxy: args.proxy || '' });
    case 'muse_protocol_confirm_otp':
      return manager.protocolConfirmOtp({
        flowId: args.flow_id,
        otpCode: args.otp_code,
        name: args.name || '',
        instanceId: args.instance_id || '',
        autoLaunch: args.auto_launch !== false,
      });
    case 'muse_native_auth':
      return manager.nativeAuthAction(args.instance_id, args.command || 'status', args.value || '');

    // Dedicated Proxy Network Tools
    case 'muse_proxy_list':
      return manager.listProxies();
    case 'muse_proxy_import': {
      const raw = String(args.proxies_text || '').trim();
      if (!raw) throw new Error('proxies_text cannot be empty');
      const isMulti = raw.includes('\n') || (!raw.includes(':') && !raw.includes('://') && raw.length > 24);
      let addedItems = [];
      let errors = [];
      if (isMulti) {
        const b = await manager.importProxiesBatch(raw);
        addedItems = b.added || [];
        errors = b.errors || [];
      } else {
        const one = await manager.addProxy({ name: args.name || '', raw });
        addedItems = [one];
      }
      if (args.auto_test !== false && addedItems.length) {
        addedItems = await Promise.all(addedItems.map((p) => manager.testProxyById(p.id)));
      }
      return { importedCount: addedItems.length, items: addedItems, errors };
    }
    case 'muse_proxy_update':
      return manager.updateProxy(args.proxy_id, {
        name: args.name,
        host: args.host,
        port: args.port,
        username: args.username,
        password: args.password,
      });
    case 'muse_proxy_delete':
      return manager.deleteProxy(args.proxy_id);
    case 'muse_proxy_test': {
      if (args.test_all || !args.proxy_id) {
        const all = manager.listProxies();
        return Promise.all(all.map((p) => manager.testProxyById(p.id)));
      }
      return manager.testProxyById(args.proxy_id);
    }
    case 'muse_check_proxy': {
      let px = args.proxy_url || '';
      if (!px && args.instance_id) {
        px = manager.getInstanceRecord(args.instance_id).proxy || '';
      }
      const res = checkProxyExitIpAsync ? await checkProxyExitIpAsync(px) : checkProxyExitIp(px);
      if (args.instance_id && res.ok) {
        manager.updateInstance(args.instance_id, { lastExitIp: res.ip, lastExitLoc: res.loc });
      }
      return res;
    }

    case 'muse_manage_proxies': {
      const act = args.action || 'list';
      if (act === 'list') return manager.listProxies();
      if (act === 'add') {
        return manager.addProxy({
          name: args.name,
          protocol: args.protocol,
          host: args.host,
          port: args.port,
          username: args.username,
          password: args.password,
          raw: args.raw_text,
        });
      }
      if (act === 'update') {
        return manager.updateProxy(args.proxy_id, {
          name: args.name,
          protocol: args.protocol,
          host: args.host,
          port: args.port,
          username: args.username,
          password: args.password,
          raw: args.raw_text,
        });
      }
      if (act === 'import_batch') return manager.importProxiesBatch(args.raw_text || '');
      if (act === 'test') return manager.testProxyById(args.proxy_id);
      if (act === 'delete') return manager.deleteProxy(args.proxy_id);
      throw new Error(`Unknown proxy action: ${act}`);
    }

    // Chat & Session
    case 'muse_get_session':
      return manager.getLiveSessionStatus(args.instance_id);
    case 'muse_list_snapshots':
      return manager.listSnapshots();
    case 'muse_save_snapshot':
      return manager.saveSnapshotFromInstance(args.instance_id, {
        label: args.label,
        email: args.email || '',
      });
    case 'muse_apply_snapshot':
      return manager.applySnapshotToInstance(args.snapshot_id, args.instance_id);
    case 'muse_send_message':
      return chat.sendMessage(args.instance_id, args.message, {
        waitForReply: args.wait_for_reply !== false,
        timeoutSec: Number(args.timeout_sec) || 120,
      });
    case 'muse_broadcast_message':
      return chat.broadcastMessage(args.message, {
        instanceIds: args.instance_ids || null,
        waitForReply: args.wait_for_reply !== false,
        timeoutSec: Number(args.timeout_sec) || 120,
      });
    case 'muse_wait_events':
      return chat.waitEvents({
        instanceIds: args.instance_ids || null,
        mode: args.mode === 'all' ? 'all' : 'any',
        timeoutSec: Number(args.timeout_sec) || 180,
      });
    case 'muse_read_conversation':
      return chat.readConversation(args.instance_id, Number(args.limit) || 15);
    case 'muse_new_chat':
      return chat.newChat(args.instance_id);
    case 'muse_click_button':
      return chat.clickButton(args.instance_id, args.button_text);
    case 'muse_screenshot': {
      const shot = await chat.screenshot(args.instance_id, args.save_path || null);
      return { id: shot.id, path: shot.path, bytes: shot.bytes };
    }
    case 'muse_remote_input':
      return chat.remoteInput(args.instance_id, {
        type: args.type || 'click',
        normX: args.norm_x ?? 0.5,
        normY: args.norm_y ?? 0.5,
        button: args.button || 'left',
        deltaX: args.delta_x || 0,
        deltaY: args.delta_y || 0,
        key: args.key || 'Enter',
        text: args.text || '',
      });
    case 'muse_upload_files': {
      const files = args.file_paths || [];
      const opts = {
        message: args.message || '',
        autoSend: args.auto_send !== false,
        waitForReply: args.wait_for_reply !== false,
        timeoutSec: Number(args.timeout_sec) || 120,
      };
      if (Array.isArray(args.instance_ids) && args.instance_ids.length > 0) {
        if (args.instance_ids.length === 1 && !args.instance_id) {
          return chat.uploadFiles(args.instance_ids[0], files, opts);
        }
        return chat.broadcastFiles(files, { ...opts, instanceIds: args.instance_ids });
      }
      if (!args.instance_id) {
        throw new Error('请指定 instance_id 或 instance_ids');
      }
      return chat.uploadFiles(args.instance_id, files, opts);
    }
    case 'muse_set_local_agent':
      return manager.setLocalAgentPermissions(args.instance_id, {
        enabled: Boolean(args.enabled),
        computerControl: args.computer_control !== false,
        filesRead: args.files_read !== false,
        filesWrite: args.files_write !== false,
        scripts: args.scripts !== false,
      });
    case 'muse_get_local_agent':
      return manager.getLocalAgentPermissions(args.instance_id);
    default:
      throw new Error(`Unknown MCP tool: ${toolName}`);
  }
}

async function readMcpResource(manager, uri) {
  if (uri === 'cockpit://state') {
    return buildStructuredConsoleState(manager, true);
  }
  if (uri === 'cockpit://accounts') {
    return manager.listInstances(true);
  }
  if (uri === 'cockpit://proxies') {
    return manager.listProxies();
  }
  if (uri === 'cockpit://guide') {
    return buildAiOperationGuide();
  }
  throw new Error(`Unknown resource URI: ${uri}`);
}

async function handleJsonRpcMessage(manager, chat, sourceTag, msg) {
  if (!msg || typeof msg !== 'object') return null;
  const { id, method, params = {} } = msg;
  if (id === undefined || id === null) return null;

  if (method === 'initialize') {
    const clientVer = params.protocolVersion || '2025-03-26';
    const ver = ['2024-11-05', '2025-03-26'].includes(clientVer) ? clientVer : '2025-03-26';
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: ver,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: true, listChanged: false },
          logging: {},
        },
        serverInfo: { name: 'muse-cockpit', version: '1.0.0' },
        instructions: MCP_SERVER_INSTRUCTIONS,
      },
    };
  }
  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }
  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
  }
  if (method === 'resources/list') {
    return { jsonrpc: '2.0', id, result: { resources: MCP_RESOURCES } };
  }
  if (method === 'resources/read') {
    try {
      const data = await readMcpResource(manager, params.uri);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          contents: [
            {
              uri: params.uri,
              mimeType: 'application/json',
              text: JSON.stringify(data, null, 2),
            },
          ],
        },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: err.message },
      };
    }
  }
  if (method === 'resources/subscribe' || method === 'resources/unsubscribe') {
    return { jsonrpc: '2.0', id, result: {} };
  }
  if (method === 'prompts/list') {
    return { jsonrpc: '2.0', id, result: { prompts: [] } };
  }
  if (method === 'tools/call') {
    try {
      const out = await executeMcpTool(manager, chat, sourceTag, params.name, params.arguments || {});
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
          isError: false,
        },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: err.message }, null, 2) }],
          isError: true,
        },
      };
    }
  }
  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}

module.exports = {
  MCP_TOOLS,
  MCP_RESOURCES,
  executeMcpTool,
  handleJsonRpcMessage,
};
