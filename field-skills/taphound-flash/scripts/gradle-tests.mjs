// One Gradle invocation. Each --tests belongs to the task immediately preceding it.
import {access,readFile,stat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {basename,join,resolve} from 'node:path';

const fail=message=>{throw Object.assign(Error(message),{code:'GRADLE_PLAN_INVALID'});};
export async function gradlePlan(file,options){
  const rows=JSON.parse(await readFile(file,'utf8'));
  if(!Array.isArray(rows)||!rows.length)fail('Expected [{task:":app:testDebugUnitTest",classes:["demo.LoginTest"]}]');
  if(options.some(x=>!/^(?:--offline|--no-build-cache|--no-parallel|--max-workers=[1-9]\d*|-P[\w.-]+(?:=.*)?)$/.test(x)))
    fail('Use only Gradle project properties, --offline, --no-build-cache, --no-parallel or --max-workers=N');
  await access('./gradlew',constants.X_OK).catch(()=>fail('Run in the project root with an executable ./gradlew'));
  const groups=new Map();
  for(const row of rows){
    if(typeof row?.task!=='string'||!/^(:[\w-]+)*:test\w*$/.test(row.task)||
       !Array.isArray(row.classes)||!row.classes.length||row.classes.some(x=>typeof x!=='string'||!/^[$\w]+(?:\.[$\w]+)*$/.test(x)))
      fail('Each task needs an absolute Gradle test task path and exact class names without wildcards');
    const parts=row.task.slice(1).split(':');
    const task=parts.pop();
    const dir=resolve(row.reportDir??join(...parts,'build','test-results',task));
    const group=groups.get(row.task)??{dir,classes:new Set()};
    if(group.dir!==dir)fail('Conflicting report directories for '+row.task);
    for(const name of row.classes)group.classes.add(name);
    groups.set(row.task,group);
  }
  const command=['./gradlew',...options],expected=new Map();
  for(const [task,group] of groups){
    command.push(task,'--rerun');
    for(const name of group.classes){
      command.push('--tests',name);
      const path=join(group.dir,'TEST-'+name+'.xml');
      if(expected.has(path))fail('Multiple tasks share '+path);
      expected.set(path,name);
    }
  }
  return {command,expected};
}

export async function reportStamp(file){
  const info=await stat(file,{bigint:true}).catch(e=>{if(e.code!=='ENOENT')throw e;});
  return info&&[info.ino,info.mtimeNs,info.ctimeNs,info.size].join('/');
}

// Preserve pipeline failures for direct Bash invocations. Do not reinterpret sh syntax as Bash.
export function protectPipeline(command){
  const shell=basename(command[0]??'');
  if(!['bash','sh','zsh','dash'].includes(shell))return;
  // -c selects command mode. Its body is the first operand after all options.
  let cIndex=-1,index=1;
  for(;index<command.length;index++){
    const arg=command[index];
    if(arg==='--'||arg==='-'){index++;break;}
    if(!/^[-+]/.test(arg))break;
    if(arg==='--rcfile'||arg==='--init-file'){index++;continue;}
    if(arg.startsWith('--'))continue;
    const optionIndex=index;
    for(let i=1;i<arg.length;i++){
      if(cIndex<0&&arg.startsWith('-')&&arg[i]==='c')cIndex=optionIndex;
      if(arg[i]==='o'||(shell==='bash'&&arg[i]==='O')){
        // zsh accepts attached option names (-oerrexit). Bash consumes a
        // separate operand for each o/O, even in the middle of a cluster.
        if(shell==='zsh'&&i+1<arg.length)break;
        index++;
      }
    }
  }
  if(cIndex<0||index>=command.length)return;
  // Ignore quoted alternation (e.g. th-ui dump --filter 'Saved|Done') and shell OR.
  const body=(command[index]??'').replace(/\\.|'[^']*'|"(?:\\.|[^"\\])*"|\|\|/gs,'');
  if(!body.includes('|'))return;
  if(shell==='sh'||shell==='dash')throw Object.assign(Error('Use bash -o pipefail -c for a pipeline, or execute ./gradlew directly'),{code:'UNSAFE_PIPELINE'});
  command.splice(cIndex,0,'-o','pipefail');
}
