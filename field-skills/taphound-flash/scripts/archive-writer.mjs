import {open, rename, rm, stat} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createHash, randomUUID} from 'node:crypto';
import {crc32, createDeflateRaw} from 'node:zlib';
import {pipeline} from 'node:stream/promises';
import {sep} from 'node:path';

export async function fileDigest(path){
  const hash=createHash('sha256');
  for await(const bytes of createReadStream(path,{highWaterMark:256*1024}))hash.update(bytes);
  return hash.digest('hex');
}

function dosDate(t) {
  const d=new Date(t);
  const year=Math.max(1980,Math.min(2107,d.getFullYear()));
  return {date:((year-1980)<<9)|((d.getMonth()+1)<<5)|d.getDate(),
    time:(d.getHours()<<11)|(d.getMinutes()<<5)|Math.floor(d.getSeconds()/2)};
}

// Keep the local ZIP sizes available for the standalone check-result reader.
// Backpatch headers rather than retaining the compressed files in memory.
export async function writeArchive(destination,files,source,{reproducible=false}={}){
  if(files.length>65535)throw Object.assign(Error('Too many files'),{code:'ZIP_TOO_LARGE'});
  const tmp=destination+'.'+randomUUID()+'.tmp';
  const fd=await open(tmp,'wx',0o600);
  let offset=0;
  async function write(bytes,position){
    for(let i=0;i<bytes.length;){
      const {bytesWritten}=await fd.write(bytes,i,bytes.length-i,position+i);
      if(!bytesWritten)throw Error('Incomplete archive write');
      i+=bytesWritten;
    }
  }
  const append=async bytes=>{await write(bytes,offset);offset+=bytes.length;};
  try{
    const central=[];
    for(const rel of files){
      const path=source(rel);
      const info=await stat(path);
      const entry=rel.split(sep).join('/');
      const isDir=entry.endsWith('/');
      if(isDir!==info.isDirectory())throw Error('Invalid ZIP entry type: '+rel);
      const name=Buffer.from(entry);
      const start=offset;
      offset+=30+name.length;
      const dataStart=offset;
      const level=/\.(?:png|webp)$/i.test(rel)?0:6;
      let crc=0,size=0;
      if(!isDir)await pipeline(createReadStream(path,{highWaterMark:256*1024}),async function* (chunks){
        for await(const data of chunks){
          size+=data.length;
          if(size>info.size)throw Error('Evidence grew during export: '+rel);
          crc=crc32(data,crc);
          yield data;
        }
      },createDeflateRaw({level,chunkSize:128*1024}),async chunks=>{
        for await(const chunk of chunks)await append(chunk);
      });
      if(!isDir&&size!==info.size)throw Error('Evidence changed during export: '+rel);
      // ZIP stores local DOS dates. Use 1980-01-01 00:00 for standalone
      // builds, preserving source times in feedback archives.
      const dt=reproducible?{date:0x21,time:0}:dosDate(info.mtime);
      const local=Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50,0);
      local.writeUInt16LE(20,4);
      local.writeUInt16LE(0x0800,6);
      local.writeUInt16LE(isDir?0:8,8);
      local.writeUInt16LE(dt.time,10);
      local.writeUInt16LE(dt.date,12);
      local.writeUInt32LE(crc,14);
      local.writeUInt32LE(offset-dataStart,18);
      local.writeUInt32LE(size,22);
      local.writeUInt16LE(name.length,26);
      await write(Buffer.concat([local,name]),start);
      const c=Buffer.alloc(46);
      c.writeUInt32LE(0x02014b50,0);
      c.writeUInt16LE(20,4);
      local.copy(c,6,4,30);
      if(isDir)c.writeUInt32LE(0x10,38);
      c.writeUInt32LE(start,42);
      central.push(c,name);
    }
    const directory=Buffer.concat(central);
    const end=Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50,0);
    end.writeUInt16LE(files.length,8);
    end.writeUInt16LE(files.length,10);
    end.writeUInt32LE(directory.length,12);
    end.writeUInt32LE(offset,16);
    await append(directory);
    await append(end);
    await fd.sync();
    await fd.close();
    const archiveSha256=await fileDigest(tmp);
    await rename(tmp,destination);
    return {archiveBytes:offset,archiveSha256};
  }finally{
    await fd.close().catch(()=>{});
    await rm(tmp,{force:true}).catch(()=>{});
  }
}
