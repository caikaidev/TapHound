// Offline fixture builder. Never installs or starts an application.
import {execFileSync} from 'node:child_process';
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readdirSync,rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import process from 'node:process';
import console from 'node:console';

const sdk=process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
if(!sdk) throw Error('Set ANDROID_HOME to an Android SDK with Platform 36 and Build Tools 36.0.0');
const jar=join(sdk,'platforms/android-36/android.jar');
const tools=join(sdk,'build-tools/36.0.0');
const root=resolve(import.meta.dirname,'../examples/office-demo');
const build=join(root,'build');
mkdirSync(build,{recursive:true});
const key=join(build,'office-debug.jks');
const apk=join(build,'office-demo.apk');
const glass=process.argv[2]==='--glassinput'&&process.argv[3];
if(process.argv.length!==2&&(!glass||process.argv.length!==4))
  throw Error('Usage: node scripts/build-office-demo.mjs [--glassinput /path/to/android-input-view-demo]');
const cwd=glass?join(root,'glass'):mkdtempSync(join(build,'assemble-'));
const run=(file,...args)=>execFileSync(file,args,{cwd,shell:false,stdio:'inherit'});
const tool=(file,...args)=>run(join(tools,file),...args);
try {
  if(!existsSync(key)) run('keytool','-genkeypair','-keyalg','RSA','-keysize','2048','-validity','3650',
    '-alias','office','-dname','CN=TapHound Local Demo','-keystore',key,'-storepass','android','-keypass','android');
  if(glass){
    const source=resolve(glass);
    run(join(source,'gradlew'),'--offline','-PglassRoot='+source,':assembleDebug');
    const signed=join(cwd,'build/outputs/apk/debug/OfficeGlass-debug.apk');
    tool('apksigner','verify',signed);
    copyFileSync(signed,apk);
  }else{
    tool('aapt2','compile','--dir',join(root,'res'),'-o','res.zip');
    tool('aapt2','link','--manifest',join(root,'AndroidManifest.xml'),'-I',jar,
      '--min-sdk-version','26','--target-sdk-version','36',
      '--java','gen','-o','base.apk','res.zip');
    run('javac','--release','17','-encoding','UTF-8','-classpath',jar,'-d','classes',
      'gen/dev/taphound/office/R.java',join(root,'basic/OfficeHost.java'),join(root,'src/OfficeActivity.java'));
    const classes=join(cwd,'classes/dev/taphound/office');
    tool('d8','--min-api','26','--lib',jar,'--output',cwd,...readdirSync(classes).map(name=>join(classes,name)));
    run('zip','-q','-0','base.apk','classes.dex');
    tool('zipalign','-f','4','base.apk','aligned.apk');
    tool('apksigner','sign','--ks',key,'--ks-pass','pass:android','--out',apk,'aligned.apk');
    tool('apksigner','verify',apk);
  }
  console.log(apk);
} finally {
  if(!glass)rmSync(cwd,{recursive:true,force:true});
}
