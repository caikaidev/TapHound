// The searchable projection is advisory. It cannot be used as a Plan or gate.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join} from 'node:path';
import {readFile,readdir,realpath} from 'node:fs/promises';
import {home,digest,save} from './local-history.mjs';

const exec=promisify(execFile);
const actions=new Set(['expect','expectActivity','waitAll','tap','tapIfPresent','longPress','swipe','type','back','wait','dump']);
const identifier=value=>typeof value==='string'&&/^[a-zA-Z][a-zA-Z0-9_-]{0,79}$/.test(value)?value:undefined;

async function project(scope){
  if(!scope?.root)throw Error('Project unavailable');
  const base=scope.kind==='git'?(await exec('git',['rev-parse','--path-format=absolute','--git-common-dir'],
    {cwd:scope.root,timeout:3000,shell:false})).stdout.trimEnd():scope.root;
  return join(home,'projects',digest(await realpath(base)),'history');
}

// Index words and Chinese bigrams without persisting free text or typed values.
function keys(text){
  const words=String(text).toLowerCase().match(/[a-z0-9]+|\p{Script=Han}+/gu)??[];
  const tokens=words.flatMap(w=>/^[a-z0-9]/.test(w)||w.length<2?[w]:
    Array.from({length:w.length-1},(_,i)=>w.slice(i,i+2)));
  return [...new Set(tokens)].slice(0,256).map(w=>digest(w).slice(0,24));
}

const resource=id=>identifier(id?.split(':id/').at(-1));

export async function remember(scope,report){
  if(process.env.TAPHOUND_HISTORY==='off')return 'disabled';
  const root=await project(scope);
  if(!/^[a-f0-9-]{36}$/.test(report.runId))throw Error('Invalid run');
  const attempts=report.attempts.flatMap(a=>{
    const steps=a.steps.filter(s=>s.status==='passed'&&actions.has(s.action)).map(s=>({
      index:s.index,action:s.action,scenario:identifier(s.scenario),resource:resource(s.resource),
      resources:s.resources?.map(resource).filter(Boolean)
    }));
    if(!steps.length)return [];
    return [{id:a.id,head:a.head,role:identifier(a.role),status:a.status,steps}];
  });
  const cases=report.cases.map(c=>identifier(c.id)).filter(Boolean);
  const searchable=[report.task,...cases,...report.cases.map(c=>c.description),
    ...attempts.flatMap(a=>a.steps.flatMap(s=>s.resources??[s.resource]))].join(' ');
  await save(join(root,report.runId+'.json'),{runId:report.runId,skill:report.skill,
    verdict:report.verdict,finishedAt:report.finishedAt,cases,attempts,keys:keys(searchable)});
  return 'saved';
}

export async function searchHistory(scope,query){
  if(process.env.TAPHOUND_HISTORY==='off')return [];
  const root=await project(scope);
  const wanted=keys(query);
  if(!wanted.length)return [];
  const rows=[];
  const head=scope.kind==='git'?await exec('git',['rev-parse','HEAD'],{cwd:scope.root,timeout:3000,shell:false})
    .then(r=>r.stdout.trim()).catch(()=>null):null;
  const files=await readdir(root,{withFileTypes:true}).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
  for(const file of files){
    if(!file.isFile()||!/^[a-f0-9-]{36}\.json$/.test(file.name))continue;
    try{
      const {keys:index,...entry}=JSON.parse(await readFile(join(root,file.name),'utf8'));
      const score=wanted.filter(k=>index.includes(k)).length;
      if(score&&Array.isArray(entry.attempts)&&typeof entry.finishedAt==='string'){
        const attempts=entry.attempts.map(a=>({...a,revision:!head||!a.head?'unknown':
          head===a.head?'sameHead':'changedHead'}));
        rows.push({...entry,attempts,score});
      }
    }catch{/* One malformed record must not hide the remaining history. */}
  }
  return rows.sort((a,b)=>b.score-a.score||b.finishedAt.localeCompare(a.finishedAt)).slice(0,5);
}
