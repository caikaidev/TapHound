import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {appendFile,cp,mkdir,mkdtemp,readFile,rename,rm,utimes,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const root=join(import.meta.dirname,'..');
async function sandbox(t){
  const cwd=await mkdtemp(join(tmpdir(),'field isolated-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  return cwd;
}
function journal(cwd,flash){
  return (op,...args)=>{
    const run=spawnSync(process.execPath,[join(flash,'scripts','feedback.mjs'),op,'--dir','case',...args],
      {cwd,env:{...process.env,TAPHOUND_HOME:join(cwd,'history')},encoding:'utf8',timeout:20000});
    assert.ok(run.stdout,run.stderr);
    return JSON.parse(run.stdout);
  };
}

test('separate hash roots bind the requested workflow and recheck it after start',async t=>{
  const dir=await sandbox(t);
  const flash=join(dir,'b3574a');
  const fix=join(dir,'58c4ed');
  await cp(join(root,'taphound-flash'),flash,{recursive:true});
  await cp(join(root,'tap-fix'),fix,{recursive:true});
  const call=journal(dir,flash);
  const start=(...extra)=>call('start','--skill','tap-fix','--task','test',...extra);
  assert.match(start().message,/--skill-dir/);
  assert.equal(start('--skill-dir',join(root,'tap-check')).code,'RUNTIME_MISMATCH');
  const file=join(fix,'SKILL.md');
  const original=await readFile(file,'utf8');
  await writeFile(file,original.replace(/version: "[^"]+"/,'version: "0.0-copy-ready"'));
  assert.equal(start('--skill-dir',fix).code,'RUNTIME_MISMATCH');
  await writeFile(file,original);
  assert.equal(start('--skill-dir','58c4ed').status,'started');
  assert.equal(call('event','--type','note','--summary','separate roots').status,'recorded');
  await appendFile(file,'\nchanged\n');
  assert.equal(call('exec','--',process.execPath,'--version').code,'RUNTIME_MISMATCH');
  assert.equal(call('export').status,'exported');
});

test('standalone ZIPs ignore source timestamps and local time zones but bind content',async t=>{
  const dir=await sandbox(t);
  await mkdir(join(dir,'scripts'));
  const pack=join(dir,'scripts/pack-standalone.mjs');
  await cp(join(root,'../scripts/pack-standalone.mjs'),pack);
  for(const name of ['tap-check','tap-fix','taphound-flash']){
    await cp(join(root,name),join(dir,'field-skills',name),{recursive:true});
  }
  const build=async TZ=>{
    execFileSync(process.execPath,[pack,dir],{cwd:dir,env:{...process.env,TZ}});
    const hash=async name=>createHash('sha256').update(await readFile(join(dir,name+'.zip'))).digest('hex');
    return [await hash('tap-check'),await hash('tap-fix')];
  };
  const file=join(dir,'field-skills/taphound-flash/FLASH.md');
  const first=await build('UTC');
  await utimes(file,946684800,946684800);
  assert.deepEqual(await build('Asia/Shanghai'),first);
  await appendFile(file,'changed');
  const changed=await build('UTC');
  assert.ok(changed.every((hash,i)=>hash!==first[i]));
});

for(const skill of ['tap-check','tap-fix']){
  test(skill+' standalone ZIP runs in an arbitrary hash directory with no sibling skills',async t=>{
    const dir=await sandbox(t);
    execFileSync(process.execPath,[join(root,'..','scripts','pack-standalone.mjs'),dir],{cwd:dir});
    const hash=join(dir,'1a5eff');
    const zip=join(dir,skill+'.zip');
    const files=execFileSync('unzip',['-Z1',zip],{encoding:'utf8'}).trim().split('\n');
    const prefix=skill+'/';
    assert.ok(files.includes(prefix));
    assert.ok(files.every(file=>file.startsWith(prefix)));
    assert.deepEqual(files.filter(x=>x.endsWith('SKILL.md')),[prefix+'SKILL.md']);
    execFileSync('unzip',['-q',zip,'-d',dir]);
    await rename(join(dir,skill),hash);
    const doc=await readFile(join(hash,'SKILL.md'),'utf8');
    assert.ok(doc.split('\n').includes('name: '+skill));
    assert.doesNotMatch(doc,/\.\.\/taphound-flash\//);
    const flash=join(hash,'taphound-flash');
    assert.ok(!files.includes(prefix+'taphound-flash/scripts/flash.mjs'));
    const {validatePlan,scenarioChecks}=await import(pathToFileURL(join(flash,'scripts','plan-schema.mjs')));
    for(const file of ['example-plan','full-chain-example','office-plan','regression-plan.example']){
      const plan=validatePlan(JSON.parse(await readFile(join(flash,'templates',file+'.json'))));
      assert.equal(plan.version,2);
      if(file==='regression-plan.example')assert.deepEqual(scenarioChecks(plan),[
        {id:'normal-chat',assertionSteps:[0]},{id:'switch-chat',assertionSteps:[2]}
      ]);
    }
    const help=execFileSync(process.execPath,[join(flash,'scripts','doctor.mjs'),'--help'],{cwd:dir,encoding:'utf8'});
    assert.match(help,/--device SERIAL/);
    const call=journal(dir,flash);
    assert.equal(call('start','--skill',skill,'--task','isolated').status,'started');
    const runtime=JSON.parse(await readFile(join(dir,'case/runtime-context.json')));
    assert.equal(runtime.layout,'standalone');
    assert.equal(runtime.skillName,skill);
    assert.equal(runtime.skillVersion,'3.31-copy-ready');
    assert.equal(runtime.skillVersion,runtime.flashVersion);
    assert.equal(call('exec','--',process.execPath,'--version').status,'passed');
    assert.equal(call('finish','--status','INCONCLUSIVE','--summary','smoke').status,'INCONCLUSIVE');
  });
}

test('symlinked timing and split CLIs produce JSON',async t=>{
  const dir=await sandbox(t);
  const {symlink}=await import('node:fs/promises');
  const flash=join(dir,'runtime');
  await symlink(join(root,'taphound-flash'),flash,'dir');
  const call=journal(dir,flash);
  assert.equal(call('start','--skill','tap-check','--task','linked').status,'started');
  const run=(name,...args)=>JSON.parse(execFileSync(process.execPath,[join(flash,'scripts',name),...args],{cwd:dir,encoding:'utf8'}));
  assert.equal(run('timing.mjs','case').attemptCount,0);
  assert.equal(run('split-feedback.mjs','case/feedback.zip','parts').uploadFiles.length,1);
});

test('importing CLI helpers without an entry script emits no deprecations',()=>{
  const code="import './timing.mjs'; import './split-feedback.mjs';";
  const result=spawnSync(process.execPath,['--throw-deprecation','--input-type=module','-e',code],
    {cwd:join(root,'taphound-flash','scripts'),encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stderr,'');
  assert.equal(result.stdout,'');
});
