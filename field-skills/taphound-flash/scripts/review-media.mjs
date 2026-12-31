import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {lstat,mkdir,readdir,rename,unlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {home} from './local-history.mjs';

const root=join(home,'review-media');
const day=86400000;
const uuid='[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}';
const owned=new RegExp('^'+uuid+'-[0-9]{3,4}-(frame-[0-9]+[.]png|(?:pending|red|pass)[.]mp4)$');
function file(name){
  if(!owned.test(name))throw Error('Invalid review media name');
  return join(root,name);
}

export async function mediaDirectory(){
  await mkdir(root,{recursive:true,mode:0o700});
  if(!(await lstat(root)).isDirectory())throw Error('Invalid media directory');
  return root;
}

// Only files in the dedicated cache with a generated name can be removed.
// Active captures stay outside the eviction queue until the case is sealed.
export async function pruneMedia(now=Date.now(),limit=2*1024**3){
  const entries=await readdir(await mediaDirectory(),{withFileTypes:true});
  const candidates=[];
  for(const entry of entries){
    const kind=owned.exec(entry.name)?.[1];
    if(!kind||!entry.isFile())continue;
    const path=file(entry.name);
    const stat=await lstat(path).catch(()=>null);
    if(!stat?.isFile())continue;
    const age=now-stat.mtimeMs;
    const days=kind==='pending.mp4'?1:kind==='red.mp4'?14:kind==='pass.mp4'?7:30;
    if(age>days*day)await unlink(path).catch(e=>{if(e.code!=='ENOENT')throw e;});
    else if(kind!=='pending.mp4')candidates.push({path,stat});
  }
  let bytes=0;
  for(const {path,stat} of candidates.sort((a,b)=>b.stat.mtimeMs-a.stat.mtimeMs)){
    bytes+=stat.size;
    if(bytes>limit)await unlink(path).catch(e=>{if(e.code!=='ENOENT')throw e;});
  }
}

export async function keyFrame(prefix,index,screenshot){
  const name=prefix+'-frame-'+index+'.png';
  await mediaDirectory();
  const path=file(name);
  await writeFile(path,'',{flag:'wx',mode:0o600});
  try{await screenshot(path);}
  catch(error){await unlink(path).catch(()=>{});throw error;}
}

export function frameUrl(prefix,index){
  return pathToFileURL(file(prefix+'-frame-'+index+'.png')).href;
}

// One serial-bound shell owns its own child. EOF also requests finalization.
// Never send a device-wide signal or interpolate input into the remote script.
export async function startVideo(serial,prefix){
  const pending=file(prefix+'-pending.mp4');
  await mediaDirectory();
  const remote='/data/local/tmp/th-'+randomUUID()+'.mp4';
  const script=[
    'umask 077','f='+remote,'trap \'rm -f "$f"\' EXIT',
    'screenrecord --bit-rate 2000000 --time-limit 180 "$f" </dev/null >/dev/null &',
    'pid=$!','echo ready','read -r stop','kill -2 "$pid" 2>/dev/null || exit 3',
    'wait "$pid" || exit 4','cat "$f"'
  ].join('\n');
  let child,ready;
  const started=new Promise(resolve=>{ready=resolve;});
  const recording=new Promise(resolve=>{
    child=execFile(process.env.ADB||'adb',['-s',serial,'shell','-T',script],
      {encoding:'buffer',timeout:200000,maxBuffer:64*1024*1024,shell:false},(error,data)=>{
        ready(false);
        resolve(error?null:data);
      });
    child.stdin?.on('error',()=>{});
    child.stdout?.once('data',()=>ready(true));
  });
  const timer=setTimeout(()=>{ready(false);child.kill('SIGKILL');},4000);
  const connected=await started;
  clearTimeout(timer);
  if(!connected)throw Error('Recorder unavailable');
  const startedAtMs=Date.now();
  return async()=>{
    const stopAtMs=Date.now();
    const deadline=setTimeout(()=>child.kill('SIGKILL'),12000);
    child.stdin.end('stop\n');
    const data=await recording;
    clearTimeout(deadline);
    const video=data?.subarray(6);
    if(data?.subarray(0,6).toString()!=='ready\n'||video.toString('ascii',4,8)!=='ftyp'||
       !video.includes('moov')||!video.includes('mdat'))throw Error('Incomplete recording');
    await writeFile(pending,video,{flag:'wx',mode:0o600});
    return {status:'pending',startedAtMs,stopAtMs,bytes:video.length};
  };
}

export function retention(run,final,gates){
  if(final.evidenceSnapshot.reproduction.red===run.name)return 'red';
  if(run.status==='passed'&&['target','regression'].some(key=>
    gates[key]?.status==='PASS'&&gates[key].attempts.includes(run.name)))return 'pass';
  return null;
}

export function videoUrl(prefix,kind){
  return pathToFileURL(file(prefix+'-'+kind+'.mp4')).href;
}

export async function settleVideos(report){
  const warnings=[];
  if(!report.attempts.some(r=>r.video?.cached))return warnings;
  try{await mediaDirectory();}catch{return ['VIDEO_CACHE_UNAVAILABLE'];}
  for(const run of report.attempts){
    if(!run.video?.cached)continue;
    const prefix=report.runId+'-'+run.id;
    try{
      const source=file(prefix+'-pending.mp4');
      if(run.video.keep)await rename(source,file(prefix+'-'+run.video.keep+'.mp4'));
      else await unlink(source);
    }catch{warnings.push('VIDEO_CACHE_'+run.id);}
  }
  return warnings;
}
