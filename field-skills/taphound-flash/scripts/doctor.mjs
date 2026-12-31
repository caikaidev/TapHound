#!/usr/bin/env node
// Keep this file runnable on its own, including before installing either Skill.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, join, sep } from 'node:path';
import { parseArgs } from 'node:util';

const usage = `node doctor.mjs [--device SERIAL] [--package APP] [--json]
检查 Node.js、ADB、在线设备和 Android Shell。多台在线时需指定 --device。
--package  额外检查应用是否已安装
--json     输出一份 JSON 报告
可选 UI 工具只检查可执行文件，不启动服务或读取屏幕。`;

function options() {
  const { values } = parseArgs({ options: {
    device: { type: 'string' }, package: { type: 'string' },
    json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }
  } });
  if (values.package !== undefined && !/^[A-Za-z]\w*(\.[A-Za-z]\w*)+$/.test(values.package))
    throw Error('无效的 --package，请指定 Android 应用包名');
  const bound = process.env.TAPHOUND_DEVICE_SERIAL;
  if (bound && values.device !== undefined && values.device !== bound)
    throw Error('--device 与 TAPHOUND_DEVICE_SERIAL 不一致');
  values.device ??= bound || undefined;
  if (values.device !== undefined && !/^[^\s-]\S*$/.test(values.device))
    throw Error('无效的 --device，请使用 adb devices 列出的序列号');
  return values;
}

function executable(command) {
  const candidates = !command.includes('/') && !command.includes(sep)
    ? (process.env.PATH ?? '').split(delimiter).map(dir => join(dir, command))
    : [command];
  return candidates.some(path => {
    try {
      accessSync(path, constants.X_OK);
      return statSync(path).isFile();
    } catch { return false; }
  });
}

function adb(...args) {
  return spawnSync(process.env.ADB || 'adb', args, {
    encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe']
  });
}

function selectDevice(requested) {
  const list = adb('devices');
  if (list.status !== 0) return { error: 'adb devices 执行失败，请检查 ADB 服务' };
  const devices = list.stdout.split(/\r?\n/)
    .map(line => line.trim().split(/\s+/))
    .filter(([id]) => !requested || id === requested);
  const online = devices.filter(([, state]) => state === 'device');
  if (online.length === 1) return { serial: online[0][0] };
  if (online.length > 1) return { error: '多台设备在线，请用 adb devices 查看序列号并指定 --device SERIAL' };
  if (devices.some(([, state]) => state === 'unauthorized'))
    return { error: 'unauthorized，请解锁设备并允许 USB 调试' };
  if (devices.some(([, state]) => state === 'offline'))
    return { error: 'offline，请重新连接设备' };
  return { error: '未找到匹配的在线设备，请检查 adb devices 或启动模拟器' };
}

function doctor(opts) {
  const checks = [];
  const report = { status: 'passed', checks };
  function check(name, status, message, code) {
    checks.push({ name, status, message });
    if (status === 'failed') {
      report.status = 'failed';
      report.failureCode ??= code;
    }
  }
  const version = process.versions.node;
  if (Number(version.split('.')[0]) >= 22) check('node', 'passed', version);
  else check('node', 'failed', version + '，请升级至 Node.js 22 或更高版本', 'ENVIRONMENT_MISSING_TOOL');

  const bridge = adb('version');
  const ready = bridge.status === 0 && bridge.stdout.trim();
  if (ready) check('adb', 'passed', bridge.stdout.trim().split(/\r?\n/)[0]);
  else check('adb', 'failed', '无法运行 adb version，请检查 Android SDK Platform-Tools、PATH 或 ADB', 'ENVIRONMENT_MISSING_TOOL');

  for (const [name, command, variable] of [
    ['mobile-mcp', 'mcp-server-mobile', 'TAPHOUND_MCP_COMMAND'],
    ['android-cli', 'android', 'TAPHOUND_ANDROID_COMMAND']
  ]) {
    if (executable(process.env[variable] || command)) check(name, 'passed', '已找到可执行文件（未探测读屏）');
    else check(name, 'warning', `未找到可执行文件 ${command}，请检查 PATH 或 ${variable}` +
      (name === 'mobile-mcp' ? '。Plan v2 中文输入需要 Mobile MCP' : '。自动读屏至少需要 Mobile MCP 或 Android CLI 之一'));
  }

  const { serial, error } = ready ? selectDevice(opts.device) : {};
  if (!ready) check('device', 'notRun', 'ADB 不可用');
  else if (error) check('device', 'failed', error, 'DEVICE_UNAVAILABLE');
  else {
    report.deviceSerial = serial;
    check('device', 'passed', serial);
  }

  if (!serial) check('shell', 'notRun', '没有选定设备');
  else {
    const sdk = adb('-s', serial, 'shell', 'getprop', 'ro.build.version.sdk');
    if (sdk.status === 0 && /^[1-9]\d*$/.test(sdk.stdout.trim()))
      check('shell', 'passed', 'Android API ' + sdk.stdout.trim());
    else check('shell', 'failed', '无法通过 adb shell 获取 Android API 级别，请检查调试权限', 'DEVICE_UNAVAILABLE');
  }

  if (!opts.package) check('app', 'notRun', '可用 --package APP 检查安装状态');
  else if (!serial) check('app', 'notRun', '没有选定设备');
  else {
    const app = adb('-s', serial, 'shell', 'pm', 'path', opts.package);
    if (app.status === 0 && /^package:\/.+\.apk\r?$/m.test(app.stdout))
      check('app', 'passed', opts.package + ' 已安装');
    else if ([0, 1].includes(app.status) && !app.stdout.trim() && !app.stderr.trim())
      check('app', 'failed', opts.package + ' 未安装，请检查包名或安装目标 APK', 'APP_NOT_INSTALLED');
    else check('app', 'failed', '无法查询应用安装状态，请检查 adb shell pm path', 'APP_CHECK_FAILED');
  }
  return report;
}

let opts;
try {
  opts = options();
} catch (error) {
  if (process.argv.slice(2).includes('--json'))
    console.log(JSON.stringify({ status: 'error', failureCode: 'USAGE', message: error.message }));
  else console.error(error.message + '\n' + usage);
  process.exitCode = 2;
}
if (opts?.help) console.log(usage);
else if (opts) {
  const report = doctor(opts);
  if (opts.json) console.log(JSON.stringify(report));
  else {
    const labels = { passed: '通过', failed: '失败', warning: '提示', notRun: '跳过' };
    for (const item of report.checks) console.log(`[${labels[item.status]}] ${item.name}  ${item.message}`);
    console.log('基础环境检查' + labels[report.status]);
  }
  process.exitCode = report.status === 'passed' ? 0 : 3;
}
