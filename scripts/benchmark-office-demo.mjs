// Opt-in emulator benchmark. Only operates on the already installed local fixture.
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import process from 'node:process';
import console from 'node:console';
import {validatePlan} from '../field-skills/taphound-flash/scripts/plan-schema.mjs';

const {values}=parseArgs({options:{device:{type:'string'},rounds:{type:'string',default:'1'},compare:{type:'boolean'}}});
const rounds=Number(values.rounds);
if(!/^emulator-\d+$/.test(values.device??'')||!Number.isInteger(rounds)||rounds<1||rounds>10)
  throw Error('Use --device emulator-PORT [--compare] [--rounds 1..10]');
const pkg='dev.taphound.office';
const root=resolve(import.meta.dirname,'..');
const cwd=join(root,'examples/office-demo');
const apk=join(cwd,'build/office-demo.apk');
const load=file=>JSON.parse(readFileSync(file,'utf8'));
const ids=['IM-02','IM-05','IM-04','MAIL-02'];
const plans=ids.map(id=>{
  const path=join(cwd,'plans',id+'.json');
  const plan=validatePlan(load(path));
  if(plan.packageName!==pkg || (id==='IM-05'?plan.activity!=='.OfficeActivity':plan.launchMode!=='current'))
    throw Error('Unexpected demo target');
  return {id,path,plan};
});
const device=values.device;
const adb=(...args)=>execFileSync('adb',['-s',device,'shell',...args],{timeout:30000,encoding:'utf8'}).trim();
if(adb('getprop','ro.kernel.qemu')!=='1') throw Error('An Android emulator is required');
const sha256=createHash('sha256').update(readFileSync(apk)).digest('hex');
const installed=adb('pm','path',pkg).match(/^package:(\/[^\s]+\.apk)$/)?.[1];
if(!installed || adb('sha256sum',installed).split(/\s/)[0]!==sha256)
  throw Error('Install this build of the office demo first');
const output=mkdtempSync(join(cwd,'build/benchmark-'));
const versions=values.compare?['3.22','3.23','3.24']:['3.24'];
const refs={'3.22':'cf1441c1afda0d4eb66217a17bc04a0ddb976fdc','3.23':'00f3ffbaa958d1bb128544e887965de9b7842a47'};
const runtimes=new Map();
for(const version of versions){
  const dir=join(output,version);
  mkdirSync(dir);
  const ref=refs[version];
  if(ref){
    const input=execFileSync('git',['archive',ref,'field-skills','scripts/pack-standalone.mjs'],{cwd:root,maxBuffer:16000000});
    execFileSync('tar',['-xf','-','-C',dir],{input});
  }
  execFileSync(process.execPath,[join(ref?dir:root,'scripts/pack-standalone.mjs'),dir]);
  execFileSync('unzip',['-q',join(dir,'tap-check.zip'),'-d',dir]);
  runtimes.set(version,join(dir,'tap-check/taphound-flash/scripts/feedback.mjs'));
}

function checkDialog(dir){
  const read=index=>load(join(dir,'dump-'+index+'.json'));
  const urgent=n=>n.pkg===pkg && n.id?.split('/').at(-1)==='urgent_body';
  const before=read(3),after=read(6);
  if(!before.some(n=>urgent(n)&&n.text==='会议地点已变更，请确认。') ||
    after.some(urgent)||!after.some(n=>n.pkg===pkg&&n.id?.split('/').at(-1)==='acknowledged'))
    throw Error('Urgent dialog evidence mismatch');
}

const runs=[];
console.log('Evidence:',output);
for(let round=0;round<rounds;round++){
  // Rotate the first version to spread emulator warm-up over three rounds.
  for(const version of [...versions.slice(round%versions.length),...versions.slice(0,round%versions.length)]){
    const dir=join(output,version,'round-'+(round+1));
    const journal=(op,...args)=>{
      const child=spawnSync(process.execPath,[runtimes.get(version),op,'--dir',dir,...args],{cwd,timeout:180000,
        encoding:'utf8',env:{...process.env,TAPHOUND_HOME:join(output,'history')},maxBuffer:16000000});
      let result;
      try { result=JSON.parse(child.stdout); } catch { /* Never print raw journal output. */ }
      const invalid=!result || typeof result!=='object' || Array.isArray(result);
      if(invalid || child.status!==0 || result.failure){
        const reason=child.error?.code??(invalid?'Invalid journal JSON':result.failure?.code??result.code??'Journal failed');
        const log=join(output,version,'round-'+(round+1)+'-'+op+'-stderr.log');
        if(child.stderr)writeFileSync(log,child.stderr,{mode:0o600});
        throw Error(op+' ('+(child.signal??child.status)+') '+reason+(child.stderr?' — stderr: '+log:''));
      }
      return result;
    };
    const row={version,round:round+1,completed:false,scenarios:[]};
    runs.push(row);
    const save=()=>writeFileSync(join(output,'summary.json'),JSON.stringify({sha256,runs},null,2)+'\n');
    adb('am','start','-S','-W','-n',pkg+'/.OfficeActivity');
    const start=Date.now();
    journal('start','--device',device,'--skill','tap-check','--task','Offline office performance sample');
    try{
      for(const {id,path,plan} of plans){
        const prior=id==='IM-05'?adb('pidof',pkg):null;
        const common=['--apk',apk,'--phase','target-validation','--require-crash-check'];
        const result=version==='3.22'
          ?journal('exec',...common,'--package',pkg,'--ui-backend','android-cli','--oracle-file',path,
            '--',process.execPath,join(import.meta.dirname,'office-demo-legacy.mjs'),path)
          :journal('run',...common,'--backend','android-cli','--plan',path);
        const attempt=load(join(dir,'attempts',result.attempt,'attempt.json'));
        if(result.status!=='passed'||attempt.apkAgreement!=='matched'||attempt.ui?.steps!==plan.steps.length)
          throw Error('Incomplete attempt or APK mismatch');
        if(id==='IM-05'&&(!prior||adb('pidof',pkg)===prior))throw Error('No process change');
        if(id==='IM-04') checkDialog(result.evidenceDir);
        row.scenarios.push({id,reads:attempt.ui.reads,readMs:attempt.ui.readMs,commandMs:attempt.timingsMs.command});
        console.log(version,round+1,id,'passed');
        save();
      }
      row.completed=true;
    }catch(error){
      row.failedScenario=ids[row.scenarios.length];
      console.error(version,row.failedScenario,error.message);
      process.exitCode=1;
    }finally{
      save();
      // These are benchmark observations. No target/existing-tests/regression gates are claimed.
      const final=journal('finish','--status','INCONCLUSIVE','--summary','Performance sample only. No acceptance verdict.');
      const {totalMs,insideMs,outsideMs,uiReadMs,uiReads,final:sealed,unmeasured}=final.performance;
      Object.assign(row,{totalMs,insideMs,outsideMs,uiReadMs,uiReads,wallMs:Date.now()-start,exportMs:final.exportMetrics.packagingDurationMs});
      if(!sealed || unmeasured.length) row.completed=false;
      save();
      console.log(version,round+1,'complete:',row.completed,'journal ms:',totalMs);
    }
    if(!row.completed)throw Error('Stopped on an incomplete round. Inspect the journal before another run.');
  }
}
