import {createServer} from 'node:net';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {chooseReader} from './ui-backends.mjs';
import {compact,deviceSession,parseCommand} from './device-session.mjs';

// One private socket per attempt. No network listener, persisted daemon or cross-device requests.
export async function startSession(device,pkg,kind,profile,evidenceDir){
  const reader=await chooseReader(device,kind,profile,pkg);
  let dir,server,closing=false,busy=false,active;
  const sockets=new Set();
  const close=async()=>{
    closing=true;
    server?.close();
    for(const socket of sockets)socket.destroy();
    await active;
    await reader.close();
    if(dir)await rm(dir,{recursive:true,force:true});
  };
  try{
    dir=await mkdtemp(join(tmpdir(),'th-'));
    const path=join(dir,'ui.sock');
    const {record,stats}=deviceSession(reader,pkg,evidenceDir);
    async function request(line){
      try{
        const argv=JSON.parse(line);
        if(!Array.isArray(argv)||!argv.every(x=>typeof x==='string'))throw Error('Invalid command');
        const data=await record(argv[0],perform=>perform(parseCommand(argv)));
        return {status:'ok',backend:reader.kind,...data};
      }catch(e){
        return {status:'error',code:e.code??'UI_COMMAND_FAILED',message:e.message};
      }
    }
    server=createServer(socket=>{
      sockets.add(socket);
      socket.on('close',()=>sockets.delete(socket));
      socket.on('error',()=>socket.destroy());
      socket.setEncoding('utf8');
      let line='';
      socket.on('data',function receive(chunk){
        line+=chunk;
        if(line.length>65536)return socket.destroy();
        if(!line.includes('\n'))return;
        socket.off('data',receive);
        if(closing||busy){
          stats.failed++;
          return socket.end(JSON.stringify({status:'error',code:'UI_BUSY'}));
        }
        busy=true;
        active=request(line).catch(e=>({status:'error',message:e.message})).then(data=>{
          busy=false;
          socket.end(JSON.stringify(data));
        });
      });
    });
    server.listen(path);
    await once(server,'listening');
    return {path,stats,close,finishCommands:async()=>{closing=true;await active;},
      capture:async phase=>(phase==='before'?reader.initial:await reader.read(10000)).map(compact)};
  }catch(e){await close();throw Object.assign(e,{selection:reader.selection,probes:reader.probes});}
}
