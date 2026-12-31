#!/usr/bin/env node
import process from 'node:process';
import console from 'node:console';
import {mkdir,readdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {URL,fileURLToPath} from 'node:url';
import {writeArchive} from '../field-skills/taphound-flash/scripts/archive-writer.mjs';

const root=fileURLToPath(new URL('../field-skills/',import.meta.url));
const output=resolve(process.argv[2]||'artifacts/standalone');
await mkdir(output,{recursive:true});
const files=['SKILL.md','taphound-flash/FLASH.md'];
for(const folder of ['scripts','references','templates']){
  for(const entry of await readdir(join(root,'taphound-flash',folder),{withFileTypes:true})){
    if(entry.isFile()&&/\.(mjs|md|json)$/.test(entry.name))
      files.push('taphound-flash/'+folder+'/'+entry.name);
  }
}
files.sort();
for(const name of ['tap-check','tap-fix']){
  const zip=join(output,name+'.zip');
  const prefix=name+'/';
  await writeArchive(zip,[prefix,...files.map(file=>prefix+file)],entry=>{
    const file=entry.slice(prefix.length);
    return file.startsWith('taphound-flash/')?join(root,file):join(root,name,file);
  },{reproducible:true});
  console.log(zip);
}
