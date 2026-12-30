#!/usr/bin/env node
/** Build independent uploads from the canonical workflows and Flash runtime. */
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {writeArchive} from './taphound-flash/scripts/archive-writer.mjs';

const root=fileURLToPath(new URL('.',import.meta.url));
const flash=join(root,'taphound-flash');
const output=resolve(process.argv[2]||'dist/standalone');
await mkdir(output,{recursive:true});
const stage=await mkdtemp(join(tmpdir(),'th-pack-'));
try{
  const files=['SKILL.md','taphound-flash/FLASH.md'];
  for(const folder of ['scripts','references','templates']){
    for(const entry of await readdir(join(flash,folder),{withFileTypes:true})){
      if(entry.isFile()&&/\.(mjs|md|json)$/.test(entry.name))
        files.push('taphound-flash/'+folder+'/'+entry.name);
    }
  }
  const source=file=>file==='SKILL.md'?join(stage,file):
    file==='taphound-flash/FLASH.md'?join(flash,'SKILL.md'):join(root,file);
  for(const name of ['tap-check','tap-fix']){
    const document=(await readFile(join(root,name,'SKILL.md'),'utf8'))
      .replace(/^Resolve Flash relative .*$/m,
        'Use only the bundled `./taphound-flash/scripts/feedback.mjs` relative to this SKILL.md. All references and templates are local. Never resolve a separate Flash installation or pass `--skill-dir` for this package.')
      .replaceAll('../taphound-flash/','./taphound-flash/')
      .replaceAll('<absolute skill-root>','<absolute directory containing this SKILL.md>');
    await writeFile(source('SKILL.md'),document);
    const zip=join(output,name+'.zip');
    const prefix=name+'/';
    const entries=[prefix,...files.map(file=>prefix+file)];
    await writeArchive(zip,entries,entry=>entry===prefix?stage:source(entry.slice(prefix.length)));
    console.log(zip);
  }
}finally{await rm(stage,{recursive:true,force:true});}
