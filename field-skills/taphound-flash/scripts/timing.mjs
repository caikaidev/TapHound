#!/usr/bin/env node
// Read-only summary for old or current journals. Never include commands, UI content or device IDs.
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';

const dir=process.argv[2];
if(!dir)throw Error('Usage: node timing.mjs <feedback-directory>');
const load=async(...parts)=>JSON.parse(await readFile(join(dir,...parts),'utf8'));
const manifest=await load('manifest.json');
const start=Date.parse(manifest.createdAt);
const end=Date.parse(manifest.final?.finishedAt??new Date().toISOString());
if(!Number.isFinite(end-start)||end<start)throw Error('Invalid case timestamps');
const attempts=[],unmeasured=[];
for(const id of (await readdir(join(dir,'attempts'))).filter(n=>/^\d+$/.test(n))){
  let run;
  try{run=await load('attempts',id,'attempt.json');}
  catch(e){if(e.code!=='ENOENT')throw e;}
  const from=Date.parse(run?.allocatedAt??run?.startedAt),to=Date.parse(run?.finishedAt);
  if(!Number.isFinite(to-from)||to<from||from<start||to>end){unmeasured.push(id);continue;}
  const timingsMs={};
  for(const key of ['command','uiPreflight','deviceCapture','git','apkCheck','logcatStart','logcatStop']){
    if(Number.isFinite(run.timingsMs?.[key]))timingsMs[key]=run.timingsMs[key];
  }
  attempts.push({id,from,to,durationMs:to-from,timingsMs,reads:run.ui?.reads,readMs:run.ui?.readMs});
}
let cursor=start;
for(const a of attempts.sort((a,b)=>a.from-b.from)){
  a.gapBeforeMs=Math.max(0,a.from-cursor);
  cursor=Math.max(cursor,a.to);
  delete a.from;
  delete a.to;
}
const tailMs=end-cursor;
const outsideMs=attempts.reduce((sum,a)=>sum+a.gapBeforeMs,tailMs);
console.log(JSON.stringify({final:!!manifest.final?.finishedAt,totalMs:end-start,insideMs:end-start-outsideMs,
  outsideMs,tailMs,unmeasured,attempts},null,2));
