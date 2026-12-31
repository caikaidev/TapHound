// Office benchmark assertions require attributable content, including for absence.
import assert from 'node:assert/strict';
import {hasAppContent,selectMatches} from '../field-skills/taphound-flash/scripts/ui-locator.mjs';

export const pkg='dev.taphound.office';
export const scenarios=['IM-02','IM-05','IM-04','MAIL-02'];

export function checkFrame(nodes,backend,expected,absent=[]){
  assert.ok(hasAppContent(nodes,pkg),'Unscoped office frame');
  // The old Android CLI fixtures have pkg but no window metadata. Mobile MCP
  // raw dumps have resource namespaces and cannot establish window type.
  if(backend==='mobile-mcp'){
    assert.ok(nodes.every(n=>n.resourcePackage!==undefined),'Missing raw hierarchy scope');
  }
  const matches=id=>selectMatches(nodes,{id},pkg).filter(n=>backend==='mobile-mcp'
    ?n.resourcePackage===pkg && n.id===pkg+':id/'+id
    :n.pkg===pkg);
  for(const [id,text] of Object.entries(expected)){
    const hits=matches(id);
    assert.equal(hits.length,1,'Expected one '+id);
    assert.ok(hits[0].text===text,'Unexpected text on '+id);
  }
  for(const id of absent)assert.equal(matches(id).length,0,'Unexpected '+id);
}

export function checkDialog(before,after,backend){
  checkFrame(before,backend,{urgent_body:'会议地点已变更，请确认。',acknowledge:'我已知晓'});
  checkFrame(after,backend,{acknowledged:'已确认提醒'},['urgent_body']);
}
