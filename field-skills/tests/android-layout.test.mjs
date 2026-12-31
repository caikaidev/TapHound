import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parseAndroidLayout} from '../taphound-flash/scripts/android-layout.mjs';
import {coordinateMatches,coordinateTap} from '../taphound-flash/scripts/ui-locator.mjs';
import {requireAppFrame} from '../taphound-flash/scripts/device-session.mjs';

const fixture=name=>readFile(new URL('../../test/fixtures/android-cli/'+name,import.meta.url),'utf8');

test('CLI 1.0 flat output keeps identities but Field requires bounds for a tap',async()=>{
  const nodes=parseAndroidLayout(await fixture('layout-output.json'));
  assert.deepEqual(nodes.map(n=>n.id),['open_search','results']);
  const [search]=coordinateMatches(nodes,{id:'open_search'});
  assert.throws(()=>coordinateTap(search),{code:'TARGET_UNAVAILABLE'});
});

test('CLI 1.1 app checks exclude same-package system controls and embedded foreign views',async()=>{
  const raw=await fixture('layout-windows.json');
  const pkg='example.app2';
  const nodes=parseAndroidLayout(raw,pkg);
  assert.equal(nodes.length,21);
  assert.equal(coordinateMatches(nodes,{id:'item4'}).length,1);
  assert.equal(coordinateMatches(nodes,{id:'item4'},pkg).length,0);
  assert.equal(coordinateMatches(nodes,{id:'item30'},pkg).length,0);
  const [match]=coordinateMatches(nodes,{text:'item32'},pkg);
  assert.equal(match.element.pkg,pkg);
  assert.equal(match.element.parent.id,'item25');
  assert.deepEqual(coordinateTap(match).point,{x:333,y:1852});
  const system=JSON.stringify(JSON.parse(raw).slice(0,2));
  assert.throws(()=>parseAndroidLayout(system,pkg));
  assert.throws(()=>requireAppFrame(parseAndroidLayout(system),pkg),{code:'UI_OBSERVATION_UNAVAILABLE'});
});

test('out-of-scope windows still block competing taps on the same frame',async()=>{
  const windows=JSON.parse(await fixture('layout-windows.json'));
  const app=windows.at(-1);
  const button=app.content[0].children[1];
  windows.unshift({type:'SYSTEM',package:app.package,content:[{...button,text:'overlay'}]});
  const nodes=parseAndroidLayout(JSON.stringify(windows),app.package);
  const [match]=coordinateMatches(nodes,{text:'item32'},app.package);
  assert.throws(()=>coordinateTap(match),{code:'TAP_POINT_AMBIGUOUS'});
});

test('empty CLI 1.1 window roots keep ownership without content or window-title',()=>{
  for(const type of ['APPLICATION','SYSTEM','INPUT_METHOD']){
    const [node]=parseAndroidLayout(JSON.stringify({type,package:'example.app',bounds:'[0,70][100,100]'}));
    assert.equal(node.windowType,type);
    assert.equal(node.windowPackage,'example.app');
    assert.throws(()=>requireAppFrame([node],'example.app'),{code:'UI_OBSERVATION_UNAVAILABLE'});
  }
});
