import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export async function appProcessState(serial, packageName, signal) {
  const shell = (...args) => exec(process.env.ADB || 'adb', ['-s', serial, 'shell', ...args], {
    timeout: 4000, signal, maxBuffer: 4 * 1024 * 1024
  });
  try {
    const { stdout } = await shell('pidof', packageName);
    if (stdout.trim()) return /^[1-9]\d*(?:\s+[1-9]\d*)*$/.test(stdout.trim()) ? 'running' : 'unknown';
  } catch (error) {
    if (error.code !== 1 || error.killed || error.stdout?.trim() || error.stderr?.trim()) return 'unknown';
  }
  // A quiet pidof miss alone cannot distinguish a dead app from an unavailable probe.
  try {
    const { stdout } = await shell('ps', '-A', '-o', 'PID,NAME');
    const [header, ...rows] = stdout.trim().split(/\r?\n/).map(line => line.trim());
    if (!/^PID\s+NAME$/.test(header) || !rows.length) return 'unknown';
    const processes = rows.map(row => /^([1-9]\d*)\s+(.+)$/.exec(row));
    if (processes.some(row => row?.[2] === packageName)) return 'running';
    return processes.every(Boolean) ? 'missing' : 'unknown';
  } catch { return 'unknown'; }
}
