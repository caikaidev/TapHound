import {spawn} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import {coordinateTap,dispatchTap} from './ui-locator.mjs';
const fail=(code,message)=>Object.assign(Error(message),{code});

class McpClient {
  constructor(command) { this.command = command; this.child = undefined; this.pending = new Map(); this.nextId = 1; this.buffer = ''; this.closed = false; }
  async connect() {
    this.child = spawn(this.command, [], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, MOBILEMCP_DISABLE_TELEMETRY: '1' } });
    this.child.stdin.on('error', e=>this.rejectPending(e));
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', s => {
      this.buffer += s;
      for (;;) {
        const idx = this.buffer.indexOf('\n'); if (idx < 0) break;
        const line = this.buffer.slice(0, idx).trim(); this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        try {
          const data = JSON.parse(line), p = this.pending.get(data.id);
          if (p) { this.pending.delete(data.id); if(data.error) p.reject(fail('MCP_ERROR', JSON.stringify(data.error))); else p.resolve(data.result); }
        } catch { /* ignore invalid provider output, pending call times out */ }
      }
    });
    this.child.on('error', e => this.rejectPending(e));
    this.child.on('exit', code => this.rejectPending(fail('MCP_DISCONNECTED', `MCP server exited: ${code}`)));
    const hello=await this.request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'taphound-field-runner', version: '0.1.0' } }, 4000);
    this.serverVersion=typeof hello?.serverInfo?.version==='string'?hello.serverInfo.version.slice(0,64):null;
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  }
  rejectPending(error) { for (const p of this.pending.values()) p.reject(error); this.pending.clear(); }
  async request(method, params = {}, timeout = 8000) {
    if(this.closed || !this.child.stdin.writable)throw fail('MCP_DISCONNECTED','Mobile MCP disconnected');
    const id = this.nextId++;
    const work = new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(id); reject(fail('MCP_TIMEOUT', `${method} timed out`)); }, timeout);
      this.pending.set(id, { resolve: x => { clearTimeout(t); resolve(x); }, reject: x => { clearTimeout(t); reject(x); } });
    });
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return work;
  }
  async supportsRawHierarchy() {
    // Legacy Android robots advertise the same tool schema but implement only the flat list.
    if (process.env.MOBILEMCP_LEGACY_ROBOT === '1') return false;
    const listing = await this.request('tools/list');
    if (!Array.isArray(listing?.tools)) throw fail('UI_UNAVAILABLE','Invalid Mobile MCP tool list');
    const reader = listing.tools.find(tool => tool?.name === 'mobile_list_elements_on_screen');
    const formats = reader?.inputSchema?.properties?.format?.enum;
    return Array.isArray(formats) && formats.includes('raw');
  }
  async tool(name, args = {}, timeoutMs=20000) {
    const r = await this.request('tools/call', { name, arguments: args }, Math.min(timeoutMs,20000));
    const text = (r.content ?? []).filter(x => x.type === 'text').map(x => x.text).join('\n');
    if (r.isError) throw fail('MCP_TOOL_FAILED', `${name}: ${text}`);
    return text;
  }
  async close() { if (this.closed) return; this.closed = true; this.rejectPending(fail('MCP_CLOSED', 'Client closed')); if (this.child) { this.child.stdin.end(); this.child.kill(); } }
}
function parseMcpElements(raw) {
  const prefix = 'Found these elements on screen: ';
  if (!raw.startsWith(prefix)) throw fail('UI_UNAVAILABLE', 'Unexpected Mobile MCP elements response');
  let list;
  try { list = JSON.parse(raw.slice(prefix.length)); }
  catch { throw fail('UI_UNAVAILABLE', 'Mobile MCP returned invalid JSON for the element list'); }
  if (!Array.isArray(list)) throw fail('UI_UNAVAILABLE', 'Mobile MCP did not provide an element list');
  return list.map(e => {
    const r = e?.coordinates ?? {};
    if (![r.x, r.y, r.width, r.height].every(Number.isFinite) || r.width <= 0 || r.height <= 0) throw fail('UI_UNAVAILABLE', 'Mobile MCP element lacks valid coordinates');
    const bounds=[r.x,r.y,r.x+r.width,r.y+r.height];
    return {id:e.identifier,text:e.text ?? e.value,desc:e.label ?? e.name,enabled:e.enabled !== false,
      visible:e.visible !== false && e.displayed !== false,clickable:e.clickable,bounds};
  });
}
// mobilecli's raw Android hierarchy preserves ancestry and the clickability
// missing from its compact list. Every root stays in the hit-test frame.
export function parseMobileHierarchy(raw) {
  const invalid=()=>{throw fail('UI_UNAVAILABLE','Invalid Mobile MCP Android hierarchy');};
  let payload;
  try { payload=JSON.parse(raw); } catch { invalid(); }
  if(!payload||typeof payload!=='object'||Array.isArray(payload))invalid();
  const {hierarchy}=payload;
  if(!Array.isArray(hierarchy)||!hierarchy.length)invalid();
  const nodes=[];
  function visit(item,parent,owners){
    if(!item||typeof item!=='object'||(item.children!=null&&!Array.isArray(item.children)))invalid();
    if(item.visible===false)return;
    const {x,y,width,height}=item.rect??{};
    if(![x,y,width,height].every(Number.isSafeInteger)||width<0||height<0||
       typeof item.clickable!=='boolean'||typeof item.enabled!=='boolean'||item.visible!==true)invalid();
    if(!width||!height)return;
    const id=item['resource-id']??'';
    if([id,item.text??'',item['content-desc']??''].some(v=>typeof v!=='string'))invalid();
    const owner=/^([\w.]+):id\//.exec(id)?.[1];
    if(owner&&owner!=='android')owners.add(owner);
    const node={id,text:item.text??'',desc:item['content-desc']??'',enabled:item.enabled,
      clickable:item.clickable,visible:true,bounds:[x,y,x+width,y+height],parent,children:[]};
    parent?.children.push(node);
    nodes.push(node);
    for(const child of item.children??[])visit(child,node,owners);
  }
  for(const root of hierarchy){
    const owners=new Set(),start=nodes.length;
    visit(root,undefined,owners);
    // There is no package field on this wire format. Only a single resource
    // namespace can scope a root. An unscoped tree cannot establish absence.
    const resourcePackage=owners.size===1?[...owners][0]:null;
    for(let i=start;i<nodes.length;i++)nodes[i].resourcePackage=resourcePackage;
  }
  if(!nodes.length)invalid();
  return nodes;
}

export async function openMobile(opts, plan, adbSerial, adbActivity) {
  const client = new McpClient(process.env.TAPHOUND_MCP_COMMAND || 'mcp-server-mobile');
  try {
    const start=performance.now();
    await client.connect();
    const connectMs=Math.round(performance.now()-start);
    const listed = JSON.parse(await client.tool('mobile_list_available_devices'));
    const android = (listed.devices ?? []).filter(d => d.platform?.toLowerCase() === 'android' && d.state !== 'offline');
    if (!opts.device && adbSerial && android.some(d => d.id !== adbSerial)) {
      throw fail('DEVICE_CONFLICT', `ADB selected ${adbSerial}, but Mobile MCP lists other Android devices. Specify --device SERIAL`);
    }
    const bound = opts.device ?? adbSerial;
    let chosen = bound ? android.find(x => x.id === bound) : android.length === 1 ? android[0] : undefined;
    // mobilecli can expose an AVD name in place of the ADB serial. Only the
    // ADB-backed reader can independently verify that alias for this session.
    const verifiedAvd=!chosen && android.length===1 && android[0].type==='emulator' &&
      android[0].state==='online' && await opts.verifyAvd?.(android[0].id);
    if (verifiedAvd) chosen=android[0];
    if (!chosen) throw fail('MCP_DEVICE_UNAVAILABLE', 'Mobile MCP requires one Android device; use --device if several are connected');
    const serial = chosen.id;
    const crashSerial = adbSerial === serial ? serial : undefined;
    if ((opts.requireCrashCheck || plan.logChecks?.length) && !crashSerial) throw fail('CAPABILITY_MISSING', 'Mobile MCP requires auxiliary ADB for Crash/Logcat evidence');
    if (plan.steps.some(x => x.action === 'expectActivity') && !crashSerial) throw fail('CAPABILITY_MISSING', 'Mobile MCP requires auxiliary ADB for Activity assertions');
    // Negotiate once, before the first observation. Never downgrade a failed raw frame.
    const raw=opts.preferRaw===true && await client.supportsRawHierarchy();
    const parse=raw?parseMobileHierarchy:parseMcpElements;
    const readElements = ms => client.tool('mobile_list_elements_on_screen', { device: serial, format: raw?'raw':'json' },ms);
    // Keep validation and freshness failures outside the transport boundary.
    const input=async(name,args)=>{
      try { return await client.tool(name,{device:serial,...args}); }
      catch(cause){
        throw Object.assign(Error('Mobile MCP input was not confirmed',{cause}),{code:'INPUT_DISPATCH_UNCONFIRMED'});
      }
    };
    const initialElements=parse(await readElements());
    return {
      kind: 'mobile-mcp', serverVersion:client.serverVersion,connectMs,device: serial, crashSerial, raw, initialElements, close: () => client.close(),
      start: async () => { await client.tool('mobile_terminate_app', { device: serial, packageName: plan.packageName }).catch(() => undefined); await client.tool('mobile_launch_app', { device: serial, packageName: plan.packageName }); },
      elements: async (ms,_signal,onParse) => {
        const data=await readElements(ms);
        const start=performance.now();
        try{return parse(data);}
        finally{onParse?.(performance.now()-start);}
      },
      tap: (hit,dispatch) => {
        const tap=coordinateTap(hit,{requireClickable:raw,flat:!raw});
        return dispatch(()=>dispatchTap(tap,
          ({point}) => client.tool('mobile_click_on_screen_at_coordinates', { device:serial, ...point })),hit.nodes);
      },
      type: (text,dispatch) => dispatch(() => input('mobile_type_keys', { text, submit: false })),
      back: async () => input('mobile_press_button', { button: 'BACK' }),
      activity: ms => adbActivity(crashSerial, plan.packageName,ms),
      screenshot: async out => { await client.tool('mobile_save_screenshot', { device: serial, saveTo: out }); },
      evidence: async out => writeFile(out, await readElements())
    };
  } catch (e) { await client.close(); throw e; }
}
