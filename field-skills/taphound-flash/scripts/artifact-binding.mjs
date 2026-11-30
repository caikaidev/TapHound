/** Local artifact identity is sticky for a device/package; black-box runs remain possible. */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const fault=(code,message)=>Object.assign(new Error(message),{code});
const readIdentity=async (dir,id)=>JSON.parse(await readFile(join(dir,'attempts',id,'apk-identity.json'),'utf8'));
export async function priorApkBinding(dir,id,serial,packageName){
  if(!serial)return null;
  const ids=(await readdir(join(dir,'attempts'))).filter(x=>/^\d{3,}$/.test(x)&&Number(x)<Number(id)).sort((a,b)=>Number(b)-Number(a));
  for(const previous of ids){
    const identity=await readIdentity(dir,previous).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
    if(identity?.serial===serial&&(!packageName||identity.packageName===packageName)&&identity.apk?.path)return identity;
  }
  return null;
}
export async function validateArtifactAttempt(dir,id,attempt){
  const identity=await readIdentity(dir,id).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
  const deviceVerification=attempt.type==='device'||attempt.deviceVerification===true||['complete','partial','runner-managed'].includes(attempt.deviceEvidence);
  if(!deviceVerification&&!identity?.apk)return;
  const prior=await priorApkBinding(dir,id,identity?.serial??attempt.device,identity?.packageName);
  if((identity?.apk||prior)&&(identity?.agreement!=='matched'||!identity?.serial||!identity?.packageName||!identity?.apk?.sha256||identity.apk.sha256!==identity.installed?.sha256))
    throw fault('APK_IDENTITY_REQUIRED', 'Attempt '+id+' has a local APK binding but lacks verified installed digest agreement; supply the package and correct APK, then rerun verification');
}
