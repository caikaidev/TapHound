// 3.22 benchmark only. Map the office fixture's fixed subset to managed th-ui.
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import process from 'node:process';
import console from 'node:console';

const plan=JSON.parse(readFileSync(process.argv[2],'utf8'));
const pkg='dev.taphound.office';
const device=process.env.TAPHOUND_DEVICE_SERIAL;
if(!process.env.TAPHOUND_UI_SOCKET || !device || plan.packageName!==pkg) throw Error('Expected a bound office session');
const adb=(...args)=>execFileSync('adb',['-s',device,'shell',...args],{encoding:'utf8',timeout:20000});
if(plan.launchMode==='activity'){
  adb('am','force-stop',pkg);
  adb('am','start','-W','-n',pkg+'/.OfficeActivity');
}
for(const [index,step] of plan.steps.entries()){
  const ui=(...args)=>JSON.parse(execFileSync('th-ui',args,{encoding:'utf8',timeout:20000}));
  if(!/^(?:\s*)(?:topResumedActivity|mResumedActivity)\s*[:=].*\sdev\.taphound\.office\//m.test(adb('dumpsys','activity','activities')))
    throw Error('Office demo is not resumed');
  let result;
  switch(step.action){
    case 'tap': result=ui('tap','--id',step.target.id);break;
    case 'type': result=ui('type','--value',step.text);break;
    case 'expect': result=ui('wait','--id',step.target.id);break;
    case 'waitAll': result=ui('wait-all','--targets',JSON.stringify(step.targets));break;
    case 'dump':
      result=ui('dump');
      writeFileSync(join(process.env.TAPHOUND_EVIDENCE_DIR,'dump-'+index+'.json'),JSON.stringify(result.elements));
      break;
    default: throw Error('Unsupported benchmark action');
  }
  console.log(JSON.stringify({index,action:step.action,result}));
}
