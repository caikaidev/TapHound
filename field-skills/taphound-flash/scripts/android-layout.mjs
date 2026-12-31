// Android CLI layout JSON retains parentage for scoped and overlapping hit tests.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {hasAppContent} from './ui-locator.mjs';
const execute=promisify(execFile);
const yes=value=>value===true||value==='true';
const no=value=>value===false||value==='false';

function hasFlag(value,flag){
  const tokens=Array.isArray(value)?value:typeof value==='string'?value.split(/[\s,|]+/):[];
  return tokens.some(token=>typeof token==='string'&&token.toLowerCase()===flag);
}

export function parseAndroidLayout(raw,pkg){
  const tree=JSON.parse(raw);
  const nodes=[];
  function visit(item,parent){
    if(!item||typeof item!=='object'||Array.isArray(item)||
      (item.children!==undefined&&!Array.isArray(item.children))||
      (item.content!==undefined&&!Array.isArray(item.content)))
      throw Error('Invalid Android layout node');
    if(yes(item['off-screen'])||yes(item.hidden)||no(item.visible)||no(item['visible-to-user'])||no(item.displayed))return;
    const b=item.bounds;
    const bounds=typeof b==='string'
      ? /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(b)?.slice(1).map(Number)
      : Array.isArray(b)?b:b&&[b.left,b.top,b.right,b.bottom];
    if(b!=null&&(!bounds||bounds.length!==4||!bounds.every(Number.isSafeInteger)))throw Error('Invalid Android layout bounds');
    const pkgName=item.packageName||item.package||parent?.pkg||'';
    const windowType=parent ? parent.windowType :
      ('content' in item || 'window-title' in item ||
        ['APPLICATION','SYSTEM','INPUT_METHOD'].includes(item.type) ? item.type??'UNKNOWN' : undefined);
    const node={
      id:item.resourceId??item['resource-id']??'',text:item.text??'',
      desc:item.contentDescription??item['content-desc']??'',
      pkg:pkgName,
      ...(windowType===undefined?{}:{windowType,windowPackage:parent?.windowPackage??pkgName}),
      enabled:!no(item.enabled)&&!hasFlag(item.state,'disabled'),visible:true,
      clickable:yes(item.clickable)||(item.clickable==null&&hasFlag(item.interactions,'clickable')),
      bounds,parent,children:[]
    };
    nodes.push(node);
    parent?.children.push(node);
    // Window wrappers use content, nested views may use children.
    for(const child of item.content??[])visit(child,node);
    for(const child of item.children??[])visit(child,node);
  }
  for(const root of Array.isArray(tree)?tree:[tree])visit(root);
  if(!nodes.some(x=>x.bounds||x.id||x.text||x.desc))throw Error('No usable Android layout nodes');
  if(pkg&&!hasAppContent(nodes,pkg))
    throw Error('Android layout does not contain the requested application');
  return nodes;
}

export async function androidLayout(serial,timeout=10000,signal,pkg,onParse){
  const {stdout:raw}=await execute(process.env.TAPHOUND_ANDROID_COMMAND||'android',
    ['layout','--device='+serial,'--no-idle'],{timeout,signal,maxBuffer:16*1024*1024});
  const start=performance.now();
  try{return {raw,nodes:parseAndroidLayout(raw,pkg)};}
  finally{onParse?.(performance.now()-start);}
}
