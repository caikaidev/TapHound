#!/usr/bin/env node
/** Split TapHound's own ZIP32 format at entry boundaries. No extraction or recompression. */
import {mkdir, open, readdir, rename, rm, stat} from 'node:fs/promises';
import {createHash, randomUUID} from 'node:crypto';
import {join, resolve} from 'node:path';
import {existsSync,realpathSync} from 'node:fs';
import {archivePriority} from './feedback-pack-policy.mjs';

const UPLOAD_LIMIT = 39_900_000;
export const isUploadPart = name => /^feedback\.part-\d{3,}\.zip$/.test(name);

async function readRange(fd, start, length) {
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const {bytesRead} = await fd.read(buffer, offset, length-offset, start+offset);
    if (!bytesRead) throw Error('Truncated feedback archive');
    offset += bytesRead;
  }
  return buffer;
}

async function groupsFor(fd, size) {
  const end = await readRange(fd, size-22, 22);
  const start = end.readUInt32LE(16);
  const length = end.readUInt32LE(12);
  const unsupported = () => Error('Expected an unmodified TapHound feedback.zip');
  if (end.readUInt32LE(0)!==0x06054b50 || start+length+22!==size || length>32*1024*1024)
    throw unsupported();
  const directory = await readRange(fd, start, length);
  const entries = [];
  let offset = 0, local = 0;
  while (offset < length) {
    if (directory.readUInt32LE(offset)!==0x02014b50 || directory.readUInt32LE(offset+42)!==local)
      throw unsupported();
    const nameSize = directory.readUInt16LE(offset+28);
    const header = directory.subarray(offset, offset+46+nameSize);
    const name = header.toString('utf8',46);
    const bytes = 30+nameSize+header.readUInt32LE(20);
    if (bytes+header.length+22 > UPLOAD_LIMIT) throw Error('Entry exceeds upload limit: '+name);
    entries.push({header,local,bytes,priority:archivePriority(name)});
    offset += header.length;
    local += bytes;
  }
  if (local!==start || entries.length!==end.readUInt16LE(10)) throw unsupported();
  // First-fit on actual compressed lengths, including both headers and the end record.
  const groups = [];
  for (const entry of entries.sort((a,b)=>a.priority-b.priority || b.bytes-a.bytes)) {
    const cost = entry.header.length+entry.bytes;
    let group = groups.find(g=>g.size+cost<=UPLOAD_LIMIT);
    if (!group) {
      group = {size:22,entries:[]};
      groups.push(group);
    }
    group.entries.push(entry);
    group.size += cost;
  }
  return groups;
}

async function writePart(fd, dir, group, index) {
  const name = 'feedback.part-'+String(index+1).padStart(3,'0')+'.zip';
  const path = join(dir,name);
  const tmp = path+'.'+randomUUID()+'.tmp';
  const out = await open(tmp,'wx',0o600);
  const hash = createHash('sha256');
  const append = async data => {await out.writeFile(data);hash.update(data);};
  try {
    let position = 0;
    for (const {header,local,bytes} of group.entries) {
      header.writeUInt32LE(position,42);
      for (let i=0;i<bytes;i+=262144)
        await append(await readRange(fd,local+i,Math.min(262144,bytes-i)));
      position += bytes;
    }
    const directory = Buffer.concat(group.entries.map(e=>e.header));
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50);
    end.writeUInt16LE(group.entries.length,8);
    end.writeUInt16LE(group.entries.length,10);
    end.writeUInt32LE(directory.length,12);
    end.writeUInt32LE(position,16);
    await append(directory);
    await append(end);
    await out.sync();
    await out.close();
    await rename(tmp,path);
    return {name,bytes:group.size,sha256:hash.digest('hex')};
  } finally {
    await out.close().catch(()=>{});
    await rm(tmp,{force:true});
  }
}

export async function prepareUploads(zip, dir) {
  const parts = [];
  if ((await stat(zip)).size > UPLOAD_LIMIT) {
    const fd = await open(zip,'r');
    try {
      const groups = await groupsFor(fd,(await fd.stat()).size);
      for (const group of groups) parts.push(await writePart(fd,dir,group,parts.length));
    } finally {await fd.close();}
  }
  for (const name of (await readdir(dir)).filter(isUploadPart))
    if (!parts.some(part=>part.name===name)) await rm(join(dir,name));
  return parts;
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.filename===realpathSync(resolve(process.argv[1]))) {
  try {
    const [zip,output] = process.argv.slice(2);
    if (!zip || !output) throw Error('Usage: node split-feedback.mjs feedback.zip NEW_OUTPUT_DIR');
    await stat(zip);
    await mkdir(output,{mode:0o700});
    const parts = await prepareUploads(zip,output);
    console.log(JSON.stringify({uploadFiles:parts.length?parts.map(p=>resolve(output,p.name)):[resolve(zip)]}));
  } catch (error) {
    console.error(error.message);
    process.exitCode=1;
  }
}
