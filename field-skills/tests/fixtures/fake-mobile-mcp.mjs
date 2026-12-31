#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const config = JSON.parse(readFileSync(new URL('./mcp-config.json', import.meta.url)));
const coordinates = { x:100, y:100, width:100, height:60 };
let clicked = false, launched = false, screenReads = 0;

function call(name, args) {
  if (process.env.FAKE_MCP_TRACE) appendFileSync(process.env.FAKE_MCP_TRACE, JSON.stringify({name,args}) + '\n');
  switch (name) {
    case 'mobile_list_available_devices':
      return JSON.stringify({ devices:config.devices.map(id => ({id, platform:'Android', state:'online',type:config.deviceType})) });
    case 'mobile_launch_app':
      launched = true;
      return 'ok';
    case 'mobile_list_elements_on_screen': {
      if(args.format==='raw'&&config.rawHierarchy){
        if(clicked&&config.afterClickRaw)return JSON.stringify(config.afterClickRaw);
        if(screenReads++&&config.nextRaw)return JSON.stringify(config.nextRaw);
        return JSON.stringify(config.rawHierarchy);
      }
      if (args.format !== 'json' || config.textOnly) return '[100,100] Hello';
      if (config.sessionFrames) return 'Found these elements on screen: ' + JSON.stringify(config.sessionFrames[Math.min(screenReads++,config.sessionFrames.length-1)]);
      if (launched && config.frames) {
        return 'Found these elements on screen: ' + JSON.stringify(config.frames[Math.min(screenReads++,config.frames.length-1)]);
      }
      const elements = config.appearance && !clicked
        ? [{ identifier:'open', text:'Open', coordinates }]
        : [{ identifier:'result', text:'Hello', label:'Messages, 46 new notifications', enabled:!config.disabled, coordinates }];
      return 'Found these elements on screen: ' + JSON.stringify(config.elements ?? elements);
    }
    case 'mobile_click_on_screen_at_coordinates':
      clicked = true;
      return 'ok';
    case 'mobile_save_screenshot':
      writeFileSync(args.saveTo, process.env.FAKE_SCREENSHOT_FILE ? readFileSync(process.env.FAKE_SCREENSHOT_FILE) : Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WTn23wAAAAASUVORK5CYII=', 'base64'));
      return 'ok';
    default:
      return 'ok';
  }
}

for await (const line of createInterface({ input:process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  if (method==='tools/list') {
    const formats=config.rawHierarchy || config.advertiseRaw ? ['json','raw'] : ['json'];
    const tools=[{name:'mobile_list_elements_on_screen',inputSchema:{properties:{format:{enum:formats}}}}];
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result:{tools}})+'\n');
    continue;
  }
  const result = params?.name
    ? { content:[{type:'text', text:call(params.name, params.arguments)}] }
    : { protocolVersion:'2025-03-26', capabilities:{tools:{}}, serverInfo:{name:'fake-mobile-mcp', version:'1'} };
  if (params?.name && config.failTool===params.name) result.isError=true;
  process.stdout.write(JSON.stringify({ jsonrpc:'2.0', id, result }) + '\n');
}
