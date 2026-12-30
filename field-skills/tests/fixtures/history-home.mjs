// Each Node test file runs in its own process. Keep all journal children off the user's home.
import {after} from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const home=mkdtempSync(join(tmpdir(),'th-test-history-'));
process.env.TAPHOUND_HOME=home;
after(()=>rmSync(home,{recursive:true,force:true}));
