#!/usr/bin/env node
import {createConnection} from 'node:net';
import {parseArgs,promisify} from 'node:util';
import {writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {cachedProfile,digest,saveProfile} from './local-history.mjs';
import {benchmark} from './ui-backends.mjs';
import {validateTarget} from './ui-locator.mjs';

async function main(args){
  const path=process.env.TAPHOUND_UI_SOCKET;
  if(args[0]==='benchmark'){
    if(path)throw Error('Run benchmark outside an active UI session');
    const options=Object.fromEntries(['device','samples','package','id','text','desc','match','output'].map(k=>[k,{type:'string'}]));
    options.refresh={type:'boolean'};
    const {values:v}=parseArgs({args:args.slice(1),options});
    const count=Number(v.samples??3);
    if(!v.device||![1,3,5,7,9].includes(count))throw Error('benchmark --device SERIAL [--package APP] [--samples 1|3|5|7|9]');
    if(process.env.TAPHOUND_DEVICE_SERIAL&&v.device!==process.env.TAPHOUND_DEVICE_SERIAL)throw Error('Device conflict');
    const keys=['id','text','desc','match'].filter(k=>v[k]!==undefined);
    const target=keys.length?validateTarget(Object.fromEntries(keys.map(k=>[k,v[k]]))):null;
    if(v.package!==undefined&&!/^[A-Za-z]\w*(\.[A-Za-z]\w*)+$/.test(v.package))
      throw Error('Invalid benchmark package');
    const sampleKey=digest(JSON.stringify([count,target,v.package]));
    const cached=v.refresh?null:await cachedProfile(v.device);
    const reused=cached?.sampleKey===sampleKey;
    const result=reused?cached:{...await benchmark(v.device,count,target,v.package),sampleKey};
    if(!reused){
      try{await saveProfile(result);}
      catch(e){console.error('Could not save benchmark: '+e.code);}
    }
    if(v.output)await writeFile(v.output,JSON.stringify(result,null,2)+'\n',{mode:0o600});
    if(!result.recommended)process.exitCode=4;
    return {...result,reused};
  }
  if(!path)throw Error('Use feedback.mjs exec --ui-backend auto --device SERIAL --package APP -- bash script.sh');
  if(args[0]==='screenshot'){
    const {values:v}=parseArgs({args:args.slice(1),options:{output:{type:'string'}}});
    if(!v.output)throw Error('screenshot requires --output FILE.png');
    const {stdout}=await promisify(execFile)(process.env.ADB||'adb',
      ['-s',process.env.TAPHOUND_DEVICE_SERIAL,'exec-out','screencap','-p'],{encoding:'buffer',maxBuffer:32*1024*1024,timeout:10000});
    if(stdout.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error('Invalid screenshot');
    await writeFile(v.output,stdout,{mode:0o600});
    return {status:'ok',path:v.output};
  }
  const socket=createConnection(path);
  socket.setTimeout(150000,()=>socket.destroy(Error('UI request timeout')));
  socket.setEncoding('utf8');
  socket.write(JSON.stringify(args)+'\n');
  let data='';
  for await(const chunk of socket)data+=chunk;
  const response=JSON.parse(data);
  if(response.status!=='ok')process.exitCode=4;
  return response;
}
try{console.log(JSON.stringify(await main(process.argv.slice(2))));}
catch(e){console.log(JSON.stringify({status:'error',message:e.message}));process.exitCode=2;}
