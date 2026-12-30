import {createHash} from 'node:crypto';
import {execFile, spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile, realpath, stat} from 'node:fs/promises';
import {relative, resolve, sep} from 'node:path';

const exec = promisify(execFile);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const options = cwd => ({cwd, timeout: 10000, env: {...process.env, LC_ALL:'C'}});
async function git(cwd, ...args) {
  return (await exec('git', args, {...options(cwd), maxBuffer:6*1024*1024})).stdout;
}

// An explicitly non-Git project is different from a repository we failed to read.
export async function sourceScope(cwd) {
  try {
    return {kind:'git',root:(await git(cwd,'rev-parse','--show-toplevel')).trimEnd()};
  } catch (error) {
    if (error.code===128 && /^fatal: not a git repository\b/m.test(error.stderr??'')) {
      return {kind:'unversioned',root:cwd};
    }
    throw error;
  }
}

function diffHash(cwd, staged) {
  const digest=createHash('sha256');
  const args=['diff','--no-ext-diff','--binary',...(staged?['--cached']:[]),'--'];
  return new Promise((done,reject)=>{
    const child=spawn('git',args,{...options(cwd),stdio:['ignore','pipe','pipe']});
    let diagnostic='';
    child.stderr.on('data',chunk=>{diagnostic=(diagnostic+chunk).slice(-512);});
    child.stdout.on('data',chunk=>digest.update(chunk));
    child.stdout.on('error',reject);
    child.on('error',reject);
    child.on('close',(code,signal)=>{
      if(code!==0 || child.killed) reject(Error('git diff failed ('+(signal??code)+') '+diagnostic));
      else done(digest.digest('hex'));
    });
  });
}

export async function captureGit(cwd, excludePath) {
  const capturedAt=new Date().toISOString();
  try {
    const scope=await sourceScope(cwd);
    if(scope.kind==='unversioned')return {...scope,available:false,capturedAt};
    const {root}=scope;
    const head=(await git(root,'rev-parse','HEAD')).trim();
    // Git reports the physical root even when the journal uses a symlinked TMPDIR.
    const own=relative(await realpath(root),await realpath(excludePath)).split(sep).join('/')+'/';
    const raw=await git(root,'status','--porcelain=v1','-z','--no-renames','--untracked-files=all');
    const lines=raw.split('\0').filter(line=>{
      const path=line.slice(3);
      return line && ![own,'.taphound/feedback/','.taphound/build/'].some(prefix=>path.startsWith(prefix));
    });
    const status=lines.join('\n');
    const paths=lines.filter(line=>line.startsWith('?? ')).map(line=>line.slice(3)).sort();
    let sourceSnapshotComplete=status.length<=20000 && paths.length<=200;
    const untracked=[];
    let bytes=0;
    for(const path of paths.slice(0,200)){
      const file=resolve(root,path);
      const info=await stat(file);
      bytes+=info.size;
      if(!info.isFile() || info.size>2*1024*1024 || bytes>8*1024*1024){
        sourceSnapshotComplete=false;
        break;
      }
      untracked.push({path,hash:hash(await readFile(file))});
    }
    const [diffSha256,stagedDiffSha256]=await Promise.all([diffHash(root,false),diffHash(root,true)]);
    if((await git(root,'rev-parse','HEAD')).trim()!==head)throw Error('HEAD changed during snapshot');
    return {...scope,head,status:status.slice(0,20000),diffSha256,stagedDiffSha256,
      untrackedContentSha256:hash(JSON.stringify(untracked)),sourceSnapshotComplete,capturedAt};
  } catch(error) {
    return {available:false,sourceSnapshotComplete:false,capturedAt,
      error:String(error.code??'GIT_ERROR')+' '+error.message.slice(0,512)};
  }
}

export function requireSource(git, bound) {
  const invalid=git?.kind!=='unversioned' && (!git?.head || git.sourceSnapshotComplete!==true);
  if(invalid || (bound && (git.kind!==bound.kind || git.root!==bound.root))){
    throw Object.assign(Error('Cannot verify the current source snapshot. '+(git?.error??
      'Check the original project root, Git state and untracked file limits.')), {code:'SOURCE_SNAPSHOT_INCOMPLETE'});
  }
}
