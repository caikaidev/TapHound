import {mkdir,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

// ADB layout dumps are an explicit diagnostic option, never an automatic UI reader.
export const autoBackends=Object.freeze(['mobile-mcp','android-cli']);
export const backends=Object.freeze([...autoBackends,'adb']);
export const home=resolve(process.env.TAPHOUND_HOME||join(homedir(),'.taphound'));
export const digest=value=>createHash('sha256').update(value).digest('hex');
const serialKey=device=>/^[a-zA-Z0-9_-]{1,128}$/.test(device)?device:'serial-'+digest(device);
// Discard older profiles that also benchmarked ADB layout dumps.
const readerRevision=6;
const profilePath=device=>join(home,'benchmarks',serialKey(device)+'.json');

export async function save(file,data){
  const temp=file+'.'+randomUUID()+'.tmp';
  await mkdir(dirname(file),{recursive:true,mode:0o700});
  try{
    await writeFile(temp,JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});
    await rename(temp,file);
  }finally{await rm(temp,{force:true}).catch(()=>{});}
  return file;
}

export async function cachedProfile(device){
  try{
    const profile=JSON.parse(await readFile(profilePath(device),'utf8'));
    const age=Date.now()-Date.parse(profile.createdAt);
    if(profile.readerRevision===readerRevision&&profile.device===device&&age>=0&&age<7*86400000&&autoBackends.includes(profile.recommended)&&
       profile.results.some(r=>r.backend===profile.recommended&&r.eligible===true))return profile;
  }catch{/* A broken or missing preference must not block real device probes. */}
}
export async function saveProfile(result){
  return save(profilePath(result.device),{...result,readerRevision});
}
export function savePerformance(id,report){
  if(!/^[a-f0-9-]{36}$/.test(id))throw Error('Invalid run ID');
  return save(join(home,'performance',id+'.json'),report);
}

// Export only bounded metrics, never serials, raw selectors, errors or paths.
export function benchmarkSummary(data){
  try{
    if(!data||!autoBackends.includes(data.recommended))return null;
    const ms=value=>Number.isSafeInteger(value)&&value>=0?value:null;
    return {recommended:data.recommended,scope:data.packageKey===undefined?'device':'application',
      measuredAt:Number.isFinite(Date.parse(data.createdAt))?new Date(data.createdAt).toISOString():null,
      results:autoBackends.flatMap(backend=>{
        const row=data.results.find(x=>x.backend===backend);
        return row?[{backend,eligible:row.eligible===true,coldMs:ms(row.coldMs),medianMs:ms(row.medianMs),
          samples:Array.isArray(row.samplesMs)?row.samplesMs.length:0}]:[];
      })};
  }catch{return null;}
}
