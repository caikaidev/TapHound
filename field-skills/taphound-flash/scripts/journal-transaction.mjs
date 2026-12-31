import {randomUUID} from 'node:crypto';
import {copyFile, link, mkdir, readFile, readdir, rename, rm, rmdir, unlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

import {isUploadPart} from './split-feedback.mjs';
const lockName='.journal-lock';
const pendingName='.finish-pending';
const busy=()=>Object.assign(Error('This case already has a writer. Wait for it to finish and retry.'),{code:'CASE_BUSY'});
export const internalEntry=name=>name===lockName || name===pendingName || name.startsWith('.writer-');

// Rename a populated directory, so two writers can never replace each other's lock.
// A dead owner's unique filename protects a later owner from a concurrent cleanup.
async function lock(dir){
  const owner=process.pid+'-'+randomUUID();
  const temp=join(dir,'.writer-'+owner);
  const path=join(dir,lockName);
  await mkdir(temp,{mode:0o700});
  try{
    await writeFile(join(temp,owner),'',{flag:'wx'});
    for(let attempt=0;attempt<3;attempt++){
      try{
        await rename(temp,path);
        return async()=>{
          await rename(path,temp);
          await rm(temp,{recursive:true,force:true});
        };
      }catch(e){
        if(!['EEXIST','ENOTEMPTY','EPERM','EACCES'].includes(e.code))throw e;
      }
      const entries=await readdir(path).catch(e=>{if(e.code!=='ENOENT')throw e;return [];});
      if(entries.length){
        const marker=entries[0];
        if(entries.length!==1 || !/^\d+-[\da-f-]+$/.test(marker))throw busy();
        try{process.kill(Number(marker.split('-')[0]),0);throw busy();}
        catch(e){if(e.code!=='ESRCH')throw busy();}
        await unlink(join(path,marker)).catch(e=>{if(e.code!=='ENOENT')throw e;});
      }
      await rmdir(path).catch(e=>{if(e.code!=='ENOENT')throw busy();});
    }
    throw busy();
  }catch(e){
    await rm(temp,{recursive:true,force:true});
    throw e;
  }
}

const outputs=['summary.md','index.json','metrics.json','timing.json','coverage.json','zip-manifest.json',
  'zip-omissions.txt','feedback.zip','export-metrics.json','timeline.jsonl','report.json','report.html'];
const missing=e=>{if(e.code!=='ENOENT')throw e;};
async function snapshot(src,dst){
  try{await link(src,dst);}
  catch(e){
    if(!['EPERM','ENOTSUP','EOPNOTSUPP','EXDEV','EMLINK'].includes(e.code))throw e;
    await copyFile(src,dst);
  }
}

// Before the manifest commit the previous checkpoint is authoritative, including
// after a process exit between two renames. Rollback can itself be interrupted.
async function recover(dir){
  const stage=join(dir,pendingName);
  const entries=await readdir(stage).catch(missing);
  if(!entries)return;
  if(entries.includes('prepared')){
    const manifest=JSON.parse(await readFile(join(dir,'manifest.json'),'utf8'));
    if(manifest.final)return;
    const backup=join(stage,'previous');
    const saved=new Set(await readdir(backup));
    const parts=[...saved,...await readdir(dir)].filter(isUploadPart);
    for(const name of new Set([...outputs,...parts])){
      if(!saved.has(name)){await unlink(join(dir,name)).catch(missing);continue;}
      const restore=join(stage,'restore-'+name);
      await unlink(restore).catch(missing);
      await snapshot(join(backup,name),restore);
      await rename(restore,join(dir,name));
    }
    await unlink(join(stage,'prepared'));
  }
  await rm(stage,{recursive:true,force:true});
}

// Read-only status must not expose a staged final index before the manifest commits.
export async function checkPublication(dir){
  const files=await readdir(join(dir,pendingName)).catch(missing);
  if(files?.includes('prepared'))throw busy();
}

export async function withJournalWriter(dir,work){
  const release=await lock(dir);
  try{
    await recover(dir);
    return await work();
  }finally{await release();}
}

export async function sealJournal(dir,prepare){
  const stage=join(dir,pendingName);
  await mkdir(stage,{mode:0o700});
  try{
    await copyFile(join(dir,'timeline.jsonl'),join(stage,'timeline.jsonl'));
    const result=await prepare(stage);
    const backup=join(stage,'previous');
    await mkdir(backup);
    const nextParts=(await readdir(stage)).filter(isUploadPart);
    const oldParts=(await readdir(dir)).filter(isUploadPart);
    for(const name of [...outputs,...oldParts])await snapshot(join(dir,name),join(backup,name)).catch(missing);
    await writeFile(join(stage,'prepared'),'1',{flag:'wx'});
    for(const name of oldParts)if(!nextParts.includes(name))await unlink(join(dir,name));
    for(const name of [...outputs,...nextParts])await rename(join(stage,name),join(dir,name));
    // Last and only commit point. A closed case always has its completed archive.
    await rename(join(stage,'manifest.json'),join(dir,'manifest.json'));
    await rm(stage,{recursive:true,force:true}).catch(()=>{});
    return result;
  }catch(error){
    await recover(dir);
    throw error;
  }
}
