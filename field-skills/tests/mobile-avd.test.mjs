import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile,copyFile,chmod} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {parseMobileHierarchy} from '../taphound-flash/scripts/mobile-session.mjs';
import {chooseReader} from '../taphound-flash/scripts/ui-backends.mjs';
import {hasAppContent,coordinateMatches,coordinateTap} from '../taphound-flash/scripts/ui-locator.mjs';

const view=(id,text,clickable=false,children=null)=>({
  'resource-id':id,text,enabled:true,visible:true,clickable,children,
  rect:{x:10,y:20,width:100,height:60}
});
const button=view('app:id/save','',true,[view('','Save')]);
const root=view('android:id/content','',false,[button]);
const parse=(...hierarchy)=>parseMobileHierarchy(JSON.stringify({hierarchy}));
const hits=nodes=>coordinateMatches(nodes,{text:'Save'},'app');

test('raw MCP scopes roots by resource namespace and keeps competitors from other roots',()=>{
  const nav=view('other:id/save','Save',true);
  const nodes=parse(root,nav);
  assert.equal(hits(nodes).length,1);
  assert.equal(hits(nodes)[0].element.parent.id,'app:id/save');
  assert.throws(()=>coordinateTap(hits(nodes)[0]),{code:'TAP_POINT_AMBIGUOUS'});
  const hit=hits(parse(root,{...nav,visible:false}))[0];
  assert.deepEqual(coordinateTap(hit).point,{x:60,y:50});
  assert.equal(hasAppContent(parse(view('','unknown')),'app'),false);
  assert.equal(hits(parse({...root,children:[button,nav]})).length,0);
  assert.throws(()=>parse({...root,clickable:undefined}),{code:'UI_UNAVAILABLE'});
  assert.throws(()=>parse({...root,rect:{}}),{code:'UI_UNAVAILABLE'});
  assert.throws(()=>parse({...root,children:{}}),{code:'UI_UNAVAILABLE'});
});

test('raw MCP reports UI_UNAVAILABLE without including invalid payloads in diagnostics',()=>{
  for(const raw of ['Found these elements on screen: []','{"hierarchy":','null','[]','true','"text"','{}']){
    assert.throws(()=>parseMobileHierarchy(raw),{
      code:'UI_UNAVAILABLE',message:'Invalid Mobile MCP Android hierarchy'
    });
  }
});

async function setup(t){
  const dir=await mkdtemp(join(tmpdir(),'th-avd-'));
  const file=name=>join(dir,name);
  const previous={...process.env};
  t.after(async()=>{
    for(const key of ['ADB','TAPHOUND_MCP_COMMAND','FAKE_MCP_TRACE']){
      if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];
    }
    await rm(dir,{recursive:true,force:true});
  });
  process.env.ADB=file('adb');
  process.env.TAPHOUND_MCP_COMMAND=file('server');
  process.env.FAKE_MCP_TRACE=file('trace');
  await copyFile(join(import.meta.dirname,'fixtures/fake-mobile-mcp.mjs'),file('server'));
  await chmod(file('server'),0o700);
  const configure=(devices,deviceType='emulator',options={rawHierarchy:{hierarchy:[root]}})=>
    writeFile(file('mcp-config.json'),JSON.stringify({devices,deviceType,...options}));
  return {file,configure};
}

test('MCP negotiates raw by capability for exact emulator and hardware serials',async t=>{
  const {file,configure}=await setup(t);
  for(const [device,type] of [['emulator-5554','emulator'],['REAL123','real']]){
    await configure([device],type);
    const reader=await chooseReader(device,'mobile-mcp');
    try{
      assert.equal(reader.mobile.raw,true);
      await reader.mobile.tap(hits(await reader.read(3000))[0],send=>send());
    }finally{await reader.close();}
  }
  const calls=(await readFile(file('trace'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(calls.filter(c=>c.args.format).map(c=>c.args.format),['raw','raw','raw','raw']);
  assert.deepEqual(calls.filter(c=>c.name.includes('click')).map(c=>c.args.device),['emulator-5554','REAL123']);
});

test('MCP uses JSON only when raw is not advertised and never retries malformed raw as flat',async t=>{
  const {file,configure}=await setup(t);
  await configure(['REAL123'],'real',{});
  const reader=await chooseReader('REAL123','mobile-mcp');
  try{ assert.equal(reader.mobile.raw,false); }finally{await reader.close();}
  await configure(['REAL123'],'real',{advertiseRaw:true});
  await assert.rejects(chooseReader('REAL123','mobile-mcp'),{code:'NO_BACKEND'});
  const calls=(await readFile(file('trace'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(calls.filter(c=>c.args.format).map(c=>c.args.format),['json','raw']);
});

test('only a verified singleton emulator alias can receive MCP reads and clicks',async t=>{
  const {file,configure}=await setup(t);
  const adb=async(second='')=>writeFile(file('adb'),`#!/bin/sh
if [ "$*" = "devices" ]; then printf 'emulator-5554\\tdevice\\n${second}'; exit 0; fi
[ "$*" = "-s emulator-5554 emu avd name" ] || exit 1
printf 'office\\r\\nOK\\r\\n'
`,{mode:0o700});
  const open=()=>chooseReader('emulator-5554','mobile-mcp');
  await adb();
  for(const [devices,type] of [[['other'],'emulator'],[['office'],'real'],[['office','other'],'emulator']]){
    await configure(devices,type);
    await assert.rejects(open,{code:'NO_BACKEND'});
  }
  await configure(['office']);
  await adb('emulator-5556\\tdevice\\n');
  await assert.rejects(open,{code:'NO_BACKEND'});
  await adb();
  const reader=await open();
  try{
    assert.equal(reader.device,'emulator-5554');
    await reader.mobile.tap(hits(reader.initial)[0],send=>send());
  }finally{await reader.close();}
  const calls=(await readFile(file('trace'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(calls.filter(c=>c.args.device),[
    {name:'mobile_list_elements_on_screen',args:{device:'office',format:'raw'}},
    {name:'mobile_click_on_screen_at_coordinates',args:{device:'office',x:60,y:50}}
  ]);
});
