import {isMutation} from './action-freshness.mjs';
/** Android logcat evidence, independent of an application's logging wrapper/tag convention.
 *  Scope a capture to this run using an injected ADB log marker and host-side step windows.
 *  This is NOT an app log assertion library: the agent must derive predicates from source.
 */
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
const execAsync = promisify(execFile);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const MATCH_LINE_LIMIT = 25000;
const CONTEXT_LINE_LIMIT = 16;
const LINE_MAX_BYTES = 8192;
const TAG = 'TapHoundFieldProbe';
const threadtime = /^(\d\d-\d\d\s+\d\d:\d\d:\d\d\.\d+)\s+(\d+)\s+(\d+)\s+([VDIWEFA])\s+(.+?):\s(.*)$/;
const msg = err => err instanceof Error ? err.message : String(err);

export class LogcatObserver {
  constructor(serial, adb = process.env.ADB || 'adb', checks = []) {
    this.serial = serial; this.adb = adb; this.entries = []; this.buffer = '';
    this.marker = `TH_FIELD_${randomUUID().replaceAll('-', '')}`;
    this.ready = false; this.overflow = false; this.fault = undefined;
    this.child = undefined; this.closed = false;
    this.predicates = checks.map(compileLogPredicate);
    this.scannedLines = 0;
    this.matchedLines = 0;
    this.contextLines = 0;
    this.discardingLine = false;
  }
  onLine(line) {
    if (!this.ready) {
      if (line.includes(this.marker) && line.includes(TAG)) this.ready = true;
      return;
    }
    if (line.includes(this.marker)) return;
    this.scannedLines++;
    if (Buffer.byteLength(line) > LINE_MAX_BYTES) {
      this.overflow = true;
      return;
    }
    const match = threadtime.exec(line);
    const entry = {
      receivedAtMs: Date.now(),
      sequence: this.entries.length,
      raw: line,
      ...(match ? {
        deviceTime: match[1], pid: Number(match[2]), tid: Number(match[3]),
        level: match[4], tag: match[5].trim(), message: match[6]
      } : { tag: undefined, message: line })
    };
    const relevant = this.predicates.length === 0 || this.predicates.some(test => test(entry));
    if (!relevant && this.contextLines >= CONTEXT_LINE_LIMIT) return;
    if (relevant && this.matchedLines >= MATCH_LINE_LIMIT) {
      this.overflow = true;
      return;
    }
    this.entries.push(entry);
    if (relevant) this.matchedLines++;
    else this.contextLines++;
  }
  async start() {
    try {
    this.child = spawn(this.adb, ['-s', this.serial, 'logcat', '-b', 'main', '-b', 'system', '-b', 'crash', '-v', 'threadtime', '-T', '1'], {
      stdio: ['ignore','pipe','pipe'], env: process.env
    });
    this.streamClosed = new Promise(resolve => this.child.once('close', resolve));
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', chunk => {
      this.buffer += chunk;
      for (;;) {
        const i = this.buffer.indexOf('\n'); if (i < 0) break;
        const line = this.buffer.slice(0,i).replace(/\r$/, ''); this.buffer = this.buffer.slice(i+1);
        if (this.discardingLine) this.discardingLine = false;
        else this.onLine(line);
      }
      if (this.buffer.length > LINE_MAX_BYTES * 2) {
        this.buffer = '';
        this.discardingLine = true;
        if (this.ready) this.overflow = true;
      }
    });
    let stderr = '';
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', x => { stderr = (stderr + x).slice(-1000); });
    this.child.on('error', error => { this.fault = msg(error); });
    this.child.on('exit', code => { if (!this.closed) this.fault = `logcat exited (${code}): ${stderr}`; });
    // Wait for spawn before writing the marker; the marker itself provides the ready fence.
    await once(this.child, 'spawn', { signal: AbortSignal.timeout(2000) });
    try {
      await execAsync(this.adb, ['-s', this.serial, 'shell', 'log', '-p', 'i', '-t', TAG, this.marker], {
        timeout: 3000, maxBuffer: 1024 * 1024
      });
    } catch (error) { throw new Error(`Cannot fence logcat start: ${msg(error)}`,{cause:error}); }
    const deadline = Date.now() + 3000;
    while (!this.ready && !this.fault && Date.now() < deadline) await sleep(30);
    if (!this.ready) throw new Error(`Logcat marker not observed; cannot prove a fresh log window (${this.fault || 'timeout'})`);
    return this;
    } catch (error) {
      this.closed = true; this.child?.kill('SIGTERM'); throw error;
    }
  }
  async wait(ms) { if (ms > 0) await sleep(ms); }
  async finish(out) {
    this.closed = true;
    if (this.child) {
      this.child.kill('SIGTERM');
      const timer = setTimeout(() => {
        this.fault ??= 'Logcat did not close after SIGTERM';
        this.child.kill('SIGKILL');
      }, 2000);
      try { await this.streamClosed; } finally { clearTimeout(timer); }
      if (this.buffer.length) this.overflow = true;
    }
    await writeFile(join(out, 'logcat.txt'), this.entries.map(x => x.raw).join('\n') + (this.entries.length ? '\n' : ''), 'utf8');
    return { path: 'logcat.txt', lines: this.entries.length, scannedLines: this.scannedLines, contextLines: this.contextLines, overflow: this.overflow, ...(this.fault ? { error: this.fault } : {}) };
  }
}

function compileLogPredicate(check) {
  const tagRegex = check.tagRegex === undefined ? undefined : new RegExp(check.tagRegex);
  const messageRegex = check.messageRegex === undefined ? undefined : new RegExp(check.messageRegex);
  const rawRegex = check.rawRegex === undefined ? undefined : new RegExp(check.rawRegex);
  return entry =>
    (check.tag === undefined || entry.tag === check.tag) &&
    (!tagRegex || tagRegex.test(entry.tag ?? '')) &&
    (check.messageContains === undefined || (entry.message ?? '').includes(check.messageContains)) &&
    (!messageRegex || messageRegex.test(entry.message ?? '')) &&
    (check.rawContains === undefined || entry.raw.includes(check.rawContains)) &&
    (!rawRegex || rawRegex.test(entry.raw));
}

export function logCheckDeadline(check, steps, uiFinishedAtMs) {
  return check.toStep === undefined
    ? uiFinishedAtMs + (check.timeoutMs ?? 1500)
    : steps[check.toStep]?.finishedAtMs;
}

/** Evaluate predicates only in declared device-operation windows. Missing positive logs
 *  are INCONCLUSIVE, not automatically a product failure (builds may suppress logging).
 */
export function evaluateLogChecks(checks, steps, observer, uiFinishedAtMs) {
  const results = [];
  let failing = false, inconclusive = !!observer.fault || observer.overflow;
  for (const check of checks) {
    const step=steps[check.fromStep];
    const action=isMutation(step?.action);
    const begin=action?step.dispatchedAtMs:step?.startedAtMs;
    const end = logCheckDeadline(check, steps, uiFinishedAtMs);
    if (begin === undefined || end === undefined) {
      results.push({ id:check.id, status:'notRun', message:'Reference UI step was not executed' });
      inconclusive = true; continue;
    }
    const matches = compileLogPredicate(check);
    const matching = observer.entries.filter(x => x.receivedAtMs >= begin && x.receivedAtMs <= end && matches(x));
    const min = check.minCount ?? (check.maxCount === 0 ? 0 : 1);
    const max = check.maxCount;
    let status = 'passed', reason;
    if (max !== undefined && matching.length > max) {
      status = 'failed'; failing = true; reason = `Observed ${matching.length} matching event(s), maximum ${max}`;
    } else if (matching.length < min) {
      status = 'inconclusive'; inconclusive = true;
      reason = `Observed ${matching.length} matching event(s), required at least ${min}; logger/filter/runtime may suppress evidence`;
    }
    if (status === 'passed' && max !== undefined && (observer.overflow || observer.fault)) {
      status = 'inconclusive';
      reason = 'Incomplete Logcat evidence cannot prove an upper count bound';
    }
    results.push({
      id:check.id, status, observedCount:matching.length, minCount:min, windowStartMs:begin, windowEndMs:end,
      ...(max === undefined ? {} : { maxCount:max }), fromStep:check.fromStep,
      ...(check.toStep === undefined ? {} : { toStep:check.toStep }),
      ...(check.sourceRef === undefined ? {} : { sourceRef:check.sourceRef }),
      matchingLines:matching.slice(0,20).map(x=>({ line:x.sequence+1, sha256:createHash('sha256').update(x.raw).digest('hex') })),
      ...(reason ? {message:reason} : {})
    });
  }
  // Require recorded events in the specified order within named groups.
  for (const [index, check] of checks.entries()) {
    if (check.orderGroup === undefined || results[index]?.status !== 'passed') continue;
    const previous = checks.slice(0,index).map((candidate,k)=>({candidate, result:results[k]}))
      .filter(x => x.candidate.orderGroup === check.orderGroup && x.result?.status === 'passed');
    if (!previous.length) continue;
    const ownLine = results[index].matchingLines[0]?.line;
    const prevLine = previous.at(-1).result.matchingLines[0]?.line;
    if (ownLine !== undefined && prevLine !== undefined && ownLine <= prevLine) {
      results[index].status = 'failed';
      results[index].message = 'Expected ordered log stages, but matched evidence is out of order or identical';
      failing = true;
    }
  }
  return {
    status: failing ? 'failed' : inconclusive ? 'inconclusive' : 'passed',
    checks: results, complete: !observer.overflow && !observer.fault && observer.ready,
    ...(observer.overflow ? { warning:'Log buffer overflow: evidence incomplete' } : {}),
    ...(observer.fault ? { warning:observer.fault } : {})
  };
}
