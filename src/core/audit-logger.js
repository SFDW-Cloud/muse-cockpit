'use strict';
/**
 * Muse Cockpit — Dual-Layer Operation Logger.
 *
 * Layer 1 (Human-Friendly): Clear, plain Simplified Chinese summary with zero code jargon.
 * Layer 2 (Technical Pro): Sanitized structured JSON Request/Response payloads, channel tag, and latency.
 */

function sanitizeForLog(obj) {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === 'string') {
    return obj.length > 360 ? `${obj.slice(0, 360)}...` : obj;
  }
  if (Array.isArray(obj)) {
    return obj.slice(0, 12).map((x) => sanitizeForLog(x));
  }
  if (typeof obj === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      if (/pass|secret|token|otp/i.test(k) && typeof v === 'string' && v.length > 0) {
        out[k] = '***';
      } else if (k === 'dataUrl' && typeof v === 'string') {
        out[k] = `[图像数据 ${v.length} 字节]`;
      } else {
        out[k] = sanitizeForLog(v);
      }
    }
    return out;
  }
  return obj;
}

function inferLogCategory(action) {
  const a = String(action || '').toLowerCase();
  if (a.includes('proxy')) return 'proxy';
  if (a.includes('protocol') || a.includes('native_auth')) return 'auth';
  if (
    a.includes('message') ||
    a.includes('conversation') ||
    a.includes('chat') ||
    a.includes('upload') ||
    a.includes('click_button') ||
    a.includes('wait_events')
  ) {
    return 'chat';
  }
  if (
    a.includes('instance') ||
    a.includes('window') ||
    a.includes('default') ||
    a.includes('tile') ||
    a.includes('focus') ||
    a.includes('snapshot')
  ) {
    return 'account';
  }
  return 'system';
}

function buildPlainChineseSummary(action, req = {}, res = {}, ok = true, errMsg = '', resolveInstanceName = (id) => id) {
  const act = String(action || '');
  const suffix = ok ? '' : `（未成功：${errMsg || '请查看技术详情'}）`;
  const instName = (id) => (id ? resolveInstanceName(id) || id : '');

  if (act === 'muse_get_console_state') return `读取了控制台全部模块的实时状态数据${suffix}`;
  if (act === 'muse_list_instances') {
    return `查看了账号与多开列表${req.filter && req.filter !== 'all' ? `（筛选: ${req.filter}）` : ''}${suffix}`;
  }
  if (act === 'muse_create_instance' || act === 'ui:instance.create') {
    return `新建了账号实例「${res?.name || req?.name || ''}」${suffix}`;
  }
  if (act === 'muse_update_instance' || act === 'ui:instance.update') {
    return `修改了账号「${instName(req.instance_id || req.id) || req.name || ''}」的设置信息${suffix}`;
  }
  if (act === 'muse_set_default_account' || act === 'ui:instance.setDefault') {
    return `将「${res?.name || instName(req.instance_id || req.id)}」设为当前默认账号${suffix}`;
  }
  if (act === 'muse_delete_instance' || act === 'ui:instance.delete') {
    return `删除了账号实例「${res?.name || req?.name || req?.instance_id || req?.id || ''}」${suffix}`;
  }
  if (act === 'muse_launch_instance' || act === 'ui:instance.launch') {
    const ipInfo = res?.exitIp ? `，实测出口 IP ${res.exitIp} (${res.exitLoc || ''})` : '';
    return `启动了账号实例「${res?.name || instName(req.instance_id || req.id)}」${ipInfo}${suffix}`;
  }
  if (act === 'muse_stop_instance' || act === 'ui:instance.stop') {
    return `停止了账号实例「${instName(req.instance_id || req.id)}」${suffix}`;
  }
  if (
    act === 'muse_window_display' ||
    act === 'muse_tile_windows' ||
    act === 'muse_focus_window' ||
    act.startsWith('ui:window.')
  ) {
    const m = String(req.mode || req.layout || act);
    if (m.includes('hide')) return `将运行中的 Muse 窗口收回后台静默运行${suffix}`;
    if (m.includes('side') || m.includes('grid')) return `将运行中的 Muse 桌面窗口弹出并自动排布${suffix}`;
    return `切换了「${instName(req.instance_id || req.id)}」的桌面窗口显示状态${suffix}`;
  }
  if (act === 'muse_protocol_send_otp' || act === 'ui:protocol.sendOtp') {
    return `向邮箱 ${req.email || ''} 发送了后台协议登录验证码${suffix}`;
  }
  if (act === 'muse_protocol_login' || act === 'ui:protocol.login') {
    if (res?.status === 'otp_required') {
      return `账号 ${req.email || ''} 需邮箱验证码确认（${res.fallbackReason || '验证码已发送至邮箱'}）${suffix}`;
    }
    const via = res?.loginMethod === 'password_direct' ? '密码直接验证通过' : '验证码验证通过';
    return `完成了账号 ${res?.email || req?.email || ''} 的后台协议登录（${via}）并自动保存凭证${suffix}`;
  }
  if (act === 'muse_protocol_confirm_otp' || act === 'ui:protocol.confirmOtp') {
    return `完成了账号 ${res?.email || req?.name || ''} 的后台协议验证码登录并自动保存凭证${suffix}`;
  }
  if (act === 'muse_proxy_list') return `读取了代理网络模块的所有线路列表${suffix}`;
  if (act === 'muse_proxy_import' || act === 'ui:proxy.add' || act === 'ui:proxy.importBatch') {
    const cnt = res?.importedCount ?? res?.addedCount ?? (res?.id ? 1 : 0);
    const first = (res?.items && res.items[0]) || (res?.added && res.added[0]) || (res?.id ? res : null);
    if (cnt === 1 && first) {
      const proto = String(first.protocol || '').toUpperCase();
      const ip = first.lastIp ? `，出口 IP ${first.lastIp}` : '';
      return `导入了代理线路「${first.name}」（自动识别协议: ${proto}${ip}）${suffix}`;
    }
    return `批量导入并自动识别了 ${cnt} 条代理线路${suffix}`;
  }
  if (act === 'muse_proxy_update' || act === 'ui:proxy.update') {
    return `修改了代理线路「${res?.name || req?.name || req?.proxy_id || ''}」的配置${suffix}`;
  }
  if (act === 'muse_proxy_delete' || act === 'ui:proxy.delete') {
    return `删除了 1 条代理线路${suffix}`;
  }
  if (act === 'muse_proxy_test' || act === 'muse_check_proxy' || act === 'ui:proxy.test') {
    if (Array.isArray(res)) return `并发检测了全部 ${res.length} 条代理线路的连通性与出口 IP${suffix}`;
    const ip = res?.lastIp || res?.ip || '';
    const ms = res?.latencyMs ? ` (${res.latencyMs} ms)` : '';
    return `检测了代理线路出口网络${ip ? `：连通正常，出口 IP ${ip}${ms}` : ''}${suffix}`;
  }
  if (act === 'muse_manage_proxies') {
    const sub = req.action || 'list';
    if (sub === 'add' || sub === 'import_batch') return `导入了代理线路「${res?.name || ''}」${suffix}`;
    if (sub === 'test') return `检测了代理线路连通性与出口 IP${res?.lastIp ? ` (${res.lastIp})` : ''}${suffix}`;
    if (sub === 'update') return `更新了代理线路「${res?.name || ''}」${suffix}`;
    if (sub === 'delete') return `删除了代理线路${suffix}`;
    return `读取了代理线路列表${suffix}`;
  }
  if (act === 'muse_send_message' || act === 'ui:chat.send') {
    const preview = String(req.message || '').slice(0, 28);
    const st =
      res?.status === 'approval_required'
        ? '（Muse 弹出确认按钮，已自动提醒主控 AI）'
        : res?.reply
          ? '（已自动回传 Muse 完整回复）'
          : '';
    return `向「${instName(req.instance_id || req.instanceId)}」发送了消息：“${preview}${String(req.message || '').length > 28 ? '...' : ''}”${st}${suffix}`;
  }
  if (act === 'muse_broadcast_message' || act === 'ui:chat.broadcast') {
    const targets = req.instance_ids || req.instanceIds || res?.targets || [];
    const preview = String(req.message || '').slice(0, 26);
    return `向 ${targets.length || '多个'} 个 Muse 窗口批量发送了消息：“${preview}${String(req.message || '').length > 26 ? '...' : ''}”${suffix}`;
  }
  if (act === 'muse_wait_events') {
    const evCount = Array.isArray(res?.events) ? res.events.length : 0;
    return `后台盯盘监听并自动回传了 ${evCount} 个 Muse 窗口的任务完成/待确认提醒事件${suffix}`;
  }
  if (act === 'muse_read_conversation') {
    return `读取了「${instName(req.instance_id)}」的最近对话内容${suffix}`;
  }
  if (act === 'muse_new_chat' || act === 'ui:chat.new') {
    return `在「${instName(req.instance_id || req.instanceId)}」开启了新对话${suffix}`;
  }
  if (act === 'muse_click_button') {
    return `在「${instName(req.instance_id)}」点击了页面按钮「${req.button_text || ''}」${suffix}`;
  }
  if (act === 'muse_get_session') {
    return `检查了「${instName(req.instance_id)}」的在线会话状态${suffix}`;
  }
  if (act === 'muse_upload_files' || act === 'ui:chat.uploadFiles') {
    const files = req.file_paths || req.filePaths || res?.files || [];
    const cnt = Array.isArray(files) ? files.length : 1;
    const targets = req.instance_ids || req.instanceIds || res?.targets;
    if (Array.isArray(targets) && targets.length > 1) {
      return `向 ${targets.length} 个 Muse 窗口批量上传了 ${cnt} 个本地文件${req.message ? `并附言：“${String(req.message).slice(0, 24)}”` : ''}${suffix}`;
    }
    return `向「${instName(req.instance_id || req.instanceId || (Array.isArray(targets) ? targets[0] : ''))}」上传了 ${cnt} 个本地文件${req.message ? `并附言：“${String(req.message).slice(0, 24)}”` : ''}${suffix}`;
  }
  if (act === 'muse_set_local_agent' || act === 'ui:instance.localAgent') {
    const on = req.enabled !== undefined ? Boolean(req.enabled) : Boolean(res?.enabled);
    return `${on ? '开启' : '关闭'}了「${res?.name || instName(req.instance_id || req.id)}」的本地电脑操控与文件读写 Agent 权限${suffix}`;
  }
  if (act === 'muse_get_local_agent') {
    return `读取了「${instName(req.instance_id)}」的本地电脑 Agent 权限配置${suffix}`;
  }
  if (act === 'muse_screenshot') {
    return `获取了「${instName(req.instance_id)}」的窗口画面快照${suffix}`;
  }
  return `执行了操作 ${act}${suffix}`;
}

module.exports = {
  sanitizeForLog,
  inferLogCategory,
  buildPlainChineseSummary,
};
