/** Local artifact identity is sticky for a device/package; black-box runs remain possible. */
import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

const fault=(code,message)=>Object.assign(new Error(message),{code});
const readIdentity=async (dir,id)=>JSON.parse(await readFile(join(dir,'attempts',id,'apk-identity.json'),'utf8'));

export function isDeviceWrapper(command = [], backend) {
  // External commands may declare any driver label. Changing the built-in
  // reader list must never let a declared device test skip the APK check.
  if (backend) return true;
  if (basename(command[0] ?? '') !== 'env') return false;
  for (const arg of command.slice(1)) {
    if (['-i', '--ignore-environment', '--'].includes(arg)) continue;
    if (!/^[A-Za-z_][\w]*=/.test(arg)) break;
    if (/^(?:SERIAL|ANDROID_SERIAL|TAPHOUND_DEVICE_SERIAL)=.+/.test(arg)) return true;
  }
  return false;
}

export async function priorApkBindings(dir,id,serial,packageName){
  const bindings = new Map();
  if(!serial)return bindings;
  const ids=(await readdir(join(dir,'attempts'))).filter(x=>/^\d{3,}$/.test(x)&&Number(x)<Number(id)).sort((a,b)=>Number(b)-Number(a));
  for(const previous of ids){
    const identity=await readIdentity(dir,previous).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
    if(identity?.serial!==serial || !identity.apk?.path || (packageName && packageName!==identity.packageName))continue;
    if(!bindings.has(identity.packageName))bindings.set(identity.packageName,identity);
    // A named lookup needs one result. Inference only distinguishes zero, one or multiple packages.
    if(packageName || bindings.size>1)break;
  }
  return bindings;
}

export async function priorApkBinding(dir,id,serial,packageName){
  const bindings=await priorApkBindings(dir,id,serial,packageName);
  return bindings.values().next().value ?? null;
}

export async function validateArtifactAttempt(dir,id,attempt){
  const identity=await readIdentity(dir,id).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
  const deviceVerification=attempt.type==='device'||attempt.deviceVerification===true||isDeviceWrapper(attempt.command,attempt.requestedBackend)||['complete','partial','runner-managed'].includes(attempt.deviceEvidence);
  if(!deviceVerification&&!identity?.apk)return;
  const prior=await priorApkBinding(dir,id,attempt.device??identity?.serial,identity?.packageName);
  if(!identity?.apk && !prior){
    if(attempt.apkAgreement==='matched')throw fault('APK_IDENTITY_REQUIRED','Missing previously matched APK evidence');
    return identity && {...identity,serial:identity.serial??attempt.device};
  }
  const matches=identity?.agreement==='matched' && identity.serial && identity.packageName &&
    (!attempt.device || identity.serial===attempt.device) &&
    identity.apk?.sha256 && identity.apk.sha256===identity.installed?.sha256;
  if(!matches)throw fault('APK_IDENTITY_REQUIRED', 'Attempt '+id+' has a local APK binding but lacks verified installed digest agreement; supply the package and correct APK, then rerun verification');
  return identity;
}
