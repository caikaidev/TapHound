// Read only TapHound's ZIP32 layout, in memory. Never extract or follow archive paths.
import {open} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {crc32,inflateRawSync} from 'node:zlib';
import {isDeepStrictEqual} from 'node:util';

const MiB=1024*1024;
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
export const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
export function requireEvidence(ok,reason='Invalid or incomplete TapHound archive'){
  if(!ok)throw Error(reason);
}

async function readPart(file,records,budget){
  const fd=await open(file,'r');
  let zip;
  try{
    const info=await fd.stat();
    budget.compressed-=info.size;
    requireEvidence(info.isFile()&&info.size>=22&&budget.compressed>=0);
    zip=await fd.readFile();
  }finally{await fd.close();}
  const end=zip.length-22;
  const directory=zip.readUInt32LE(end+16);
  requireEvidence(zip.readUInt32LE(end)===0x06054b50&&directory+zip.readUInt32LE(end+12)===end&&
    zip.readUInt32LE(end+4)===0&&zip.readUInt16LE(end+20)===0&&zip.readUInt16LE(end+8)===zip.readUInt16LE(end+10));
  let pos=directory,local=0;
  for(let i=0;i<zip.readUInt16LE(end+10);i++){
    requireEvidence(pos+46<=end&&local+30<=directory&&zip.readUInt32LE(pos)===0x02014b50&&
      zip.readUInt32LE(pos+42)===local&&zip.readUInt32LE(local)===0x04034b50);
    const n=zip.readUInt16LE(pos+28),start=local+30+n;
    const next=start+zip.readUInt32LE(pos+20),size=zip.readUInt32LE(pos+24);
    budget.raw-=size;
    requireEvidence(n>0&&next<=directory&&pos+46+n<=end&&size<=32*MiB&&budget.raw>=0&&
      zip.readUInt32LE(pos+30)===0&&zip.readUInt16LE(pos+8)===0x800&&zip.readUInt16LE(pos+10)===8&&
      zip.subarray(local+4,local+30).equals(zip.subarray(pos+6,pos+32))&&
      zip.subarray(local+30,start).equals(zip.subarray(pos+46,pos+46+n)));
    const name=zip.toString('utf8',local+30,start);
    requireEvidence(!records.has(name)&&!name.includes('\\')&&!name.split('/').some(p=>['','.','..'].includes(p)));
    const bytes=inflateRawSync(zip.subarray(start,next),{maxOutputLength:Math.max(1,size)});
    requireEvidence(bytes.length===size&&crc32(bytes)===zip.readUInt32LE(pos+16),'Corrupt feedback entry');
    records.set(name,bytes);
    local=next;
    pos+=46+n;
  }
  requireEvidence(local===directory&&pos===end);
  return {bytes:zip.length,sha256:digest(zip)};
}

export async function readFeedback(files,receipt){
  const records=new Map(),budget={compressed:104*MiB,raw:80*MiB};
  const parts=[];
  for(const file of files)parts.push(await readPart(file,records,budget));
  if(receipt){
    const expected=files.length===1?[{bytes:receipt.archiveBytes,sha256:receipt.archiveSha256}]:receipt.uploadParts;
    requireEvidence(expected?.length===parts.length&&parts.every(part=>expected.some(e=>
      e.bytes===part.bytes&&e.sha256===part.sha256)),'Export receipt does not match input');
  }
  function get(name){
    requireEvidence(records.has(name),'Missing feedback record or upload part');
    return records.get(name);
  }
  const json=name=>JSON.parse(get(name));
  const lines=name=>get(name).toString('utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));
  const pack=json('zip-manifest.json'),manifest=json('manifest.json'),index=json('index.json');
  requireEvidence(record(pack)&&Array.isArray(pack.included)&&Array.isArray(pack.omitted)&&
    Array.isArray(pack.criticalMissing)&&record(manifest)&&record(index)&&Array.isArray(index.attempts),
    'Invalid feedback manifest or index');
  if(receipt)requireEvidence(receipt.journalSha256===pack.journalSha256,'Export journal mismatch');
  const expected=new Set([...pack.included,'zip-manifest.json','zip-omissions.txt']);
  requireEvidence(expected.size===records.size&&[...expected].every(p=>records.has(p))&&
    pack.verdictEvidenceStatus==='complete'&&pack.criticalMissing.length===0&&
    pack.journalSha256===digest(get('timeline.jsonl')),'Incomplete verdict evidence or journal mismatch');
  const events=lines('timeline.jsonl'),final=manifest.final;
  requireEvidence(final&&events.at(-1)?.type==='finish'&&events.at(-1).summary===final.status+': '+final.summary&&
    isDeepStrictEqual(index.final,final)&&events.length===index.events,'Expected a sealed case with consistent final records');
  const snapshot=final.evidenceSnapshot;
  requireEvidence(record(snapshot),'Missing or invalid evidence snapshot');
  requireEvidence(record(snapshot.gates)&&record(index.gates)&&['target','existing-tests','regression'].every(key=>{
    const gate=index.gates[key];
    return gate===null?snapshot.gates[key]===null:record(gate)&&record(snapshot.gates[key])&&
      Array.isArray(gate.attempts)&&Array.isArray(gate.evidence)&&Array.isArray(gate.reports);
  }),'Missing or invalid gate snapshot');
  requireEvidence(record(snapshot.reproduction)&&['red','green'].every(key=>{
    const id=snapshot.reproduction[key];
    return id===null||(typeof id==='string'&&/^\d{3,4}$/.test(id));
  }),'Missing or invalid reproduction evidence');
  const runs=index.attempts.map(row=>{
    const name=row.name;
    requireEvidence(typeof name==='string'&&/^\d{3,4}$/.test(name));
    const path='attempts/'+name+'/attempt.json';
    if(row.status==='interrupted'&&!records.has(path))return {name,status:row.status};
    const run=json(path);
    requireEvidence(row.status===run.status&&row.commandSha256===run.commandSha256&&row.planSha256===run.planSha256);
    return {...run,name};
  });
  requireEvidence(new Set(runs.map(r=>r.name)).size===runs.length&&
    [...records.keys()].filter(p=>/^attempts\/\d+\/attempt\.json$/.test(p)).length===runs.filter(r=>r.status!=='interrupted').length);
  const hashes=new Map();
  function verify(path,sha){
    if(!hashes.has(path))hashes.set(path,digest(get(path)));
    requireEvidence(sha&&hashes.get(path)===sha,'Evidence digest mismatch');
  }
  for(const event of events){
    if(['assertion-evaluated','reproduction-confirmed','reproduction-not-observed'].includes(event.type)&&event.evidence)
      verify(event.evidence,event.evidenceSha256);
  }
  for(const gate of Object.values(index.gates).filter(Boolean)){
    for(const e of gate.evidence??[])verify(e.path,e.sha256);
    for(const e of gate.reports??[])verify(e.saved,e.sha256);
  }
  return {records,pack,manifest,index,events,runs,json,lines};
}
