// Self-contained local document. Only generated media paths are active URLs.
const esc=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;");
const gateNames={target:'目标验证','existing-tests':'既有测试',regression:'关联回归'};
const roles={'target-validation':'目标验证',target:'目标',regression:'关联回归',scenario:'场景',command:'命令',device:'设备验证',RED:'RED · 修复前复现',GREEN:'GREEN · 修复后复验'};
const role=value=>esc(Object.hasOwn(roles,value)?roles[value]:value);
const labels={notRun:'无执行记录',recorded:'已记录',passed:'通过',failed:'失败',skipped:'跳过',unconfirmed:'未确认',inconclusive:'无法判定'};
const verbs={tap:'点击',tapIfPresent:'可选点击',type:'输入',waitAll:'同屏检查',expect:'检查',expectActivity:'检查页面',longPress:'长按',back:'返回',swipe:'滑动',dump:'读取布局'};
const style=`
*{box-sizing:border-box}body{margin:0;background:#f5f6fa;color:#18283b;font:15px/1.65 system-ui,sans-serif;overflow-wrap:anywhere}
main,header>div{max-width:1030px;margin:auto;padding:26px 30px}header{background:#142b40;color:white;border-bottom:4px solid #41c4ae}
header small{letter-spacing:.1em;color:#addfd7}h1{line-height:1.3;font-size:28px;margin:18px 0 10px}h2{font-size:19px;margin:28px 0 10px}
h3,p{margin:6px 0}article,details{padding:16px 20px;background:white;border:1px solid #dbe1e9;border-radius:12px;margin:9px 0}
summary{cursor:pointer;font-weight:600}small,.sub{color:#566980;font-size:13px}a,button{color:#006669;text-underline-offset:3px}
button{cursor:pointer;border:0;background:#eaf4f6;border-radius:6px;padding:5px}b{font:600 13px/1.6 system-ui;display:inline-block;padding:2px 9px;background:#fff0cf;color:#875312;border-radius:6px}
.good{color:#046551;background:#d9f6e9}.bad{color:#a02035;background:#ffe3e7}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
.row{display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}.row strong{flex:1}.strip{display:flex;gap:14px;overflow:auto}
figure{flex:none;margin:8px 0}img{height:230px;max-width:75vw;object-fit:contain;border:1px solid #dbe1e9;border-radius:8px}
video{background:#152a3d;max-width:100%;max-height:55vh;display:block;margin:12px auto}table{width:100%;border-collapse:collapse;font-size:14px}
td:last-child,th:last-child{white-space:nowrap;text-align:right;font-variant-numeric:tabular-nums}
td:first-child,th:first-child{min-width:3em}td:nth-child(3){min-width:7em}
td,th{text-align:left;padding:9px;border-bottom:1px solid #e1e6ef}th{color:#53687f;font-weight:500}tr:target,details:target{background:#f1fcfa}
aside{margin:10px 0;padding:10px 15px;border-left:3px solid #e6a234;background:#fffaee}footer{padding:20px 0}
@media(max-width:650px){main,header>div{padding:16px}.grid{grid-template-columns:1fr;gap:0}article,details{padding:12px}td,th{padding:5px 3px;font-size:12px}h1{font-size:22px}}
`;
const script=`
function reveal(){
  const el=document.getElementById(location.hash.slice(1));
  if(!el)return;
  const parent=el.closest('details');
  if(parent)parent.open=true;
  el.scrollIntoView({block:'center'});
}
addEventListener('hashchange',reveal);
addEventListener('DOMContentLoaded',reveal);
document.addEventListener('error',event=>{
  const item=event.target;
  if(item.matches?.('video,img'))item.replaceWith('本地媒体已清理或无法读取');
},true);
document.addEventListener('click',event=>{
  const button=event.target.closest('button[data-time]');
  if(!button)return;
  const video=button.closest('details').querySelector('video');
  if(video){video.currentTime=Number(button.dataset.time);video.scrollIntoView({block:'nearest'});}
});
`;
function badge(value){
  const tone=['passed','PASS','FIXED'].includes(value)?'good':['failed','FAIL','FAILED','error'].includes(value)?'bad':'';
  return `<b class="${tone}">${esc(Object.hasOwn(labels,value)?labels[value]:value)}</b>`;
}
function picture(url,caption){
  return `<figure><a href="${esc(url)}"><img loading="lazy" alt="打开截图" src="${esc(url)}"></a><figcaption>${esc(caption)}</figcaption></figure>`;
}

function flowSummary(flow,attemptId){
  if(!flow)return '';
  const links=flow.entries.map(e=>`<a href="#a${attemptId}-${esc(e.index)}">${esc(e.id)} 起点复核</a> ${badge(e.status)}`);
  return `<p>共享导航来自 <a href="#a${esc(flow.sourceAttempt)}-${esc(flow.checkpoint)}">#${esc(flow.sourceAttempt)} 的步骤 ${esc(flow.checkpoint)}</a>。
  ${flow.start==='current'?'从当前页开始':'首次重新导航'}，与逐个执行完整前缀相比，省去 ${esc(flow.avoidedSteps)} 步。</p>
  <p class="sub">${links.join(' · ')}</p>`;
}
function attempt(a){
  const video=a.video?.url;
  const body=a.steps.map(s=>{
    const offset=(s.startedAtMs-a.video?.startedAtMs)/1000;
    const seek=video&&Number.isFinite(offset)&&offset>=0&&s.startedAtMs<a.video.stopAtMs?`<button data-time="${offset.toFixed(2)}">▶ ${offset.toFixed(1)}s</button>`:'';
    return `<tr id="a${a.id}-${esc(s.index)}"><td>${esc(s.index)} ${seek}</td>
<td>${esc(Object.hasOwn(verbs,s.action)?verbs[s.action]:s.action)} ${esc(s.details)} <small>${esc(s.scenario)}</small></td>
<td>${badge(s.status)} ${esc(s.observed)} ${s.frameMissing?'· 关键截图缺失':''}</td><td>${esc(s.durationMs??'—')}</td></tr>`;
  }).join('');
  return `<details id="a${a.id}" ${['GREEN','RED'].includes(a.role)?'open':''}>
<summary>#${a.id}&emsp;${role(a.role)}&emsp;${badge(a.status)}&emsp;<small>${esc(a.backend)} · ${esc(a.launch)} ${esc(a.failure)}</small></summary>
${flowSummary(a.flow,a.id)}
${a.gap?`<aside>${esc(a.gap)}</aside>`:''}
${video?`<video controls preload="metadata" src="${esc(video)}"></video><small>${a.video.limited?'已达到 180 秒录制上限，后续步骤未录制。':''}按步骤跳转的时间为估算值。视频仅供人工复核。</small>`:a.video?`<p class="sub">${a.video.cached?'本次录像不保留':'录屏不可用'}</p>`:''}
<div class="strip">${a.images.filter(p=>p.includes('/before-')).map(p=>picture(p,'开始前')).join('')}
${a.steps.filter(s=>s.frame).map(s=>picture(s.frame,'步骤 '+s.index+' 后')).join('')}
${a.images.filter(p=>!p.includes('/before-')).map(p=>picture(p,'结束时')).join('')}</div>
${body?`<table><thead><tr><th>步骤</th><th>操作与预期</th><th>执行记录</th><th>ms</th></tr></thead><tbody>${body}</tbody></table>`:'<p>无可展示的 UI 步骤</p>'}
<a href="attempts/${a.id}/attempt.json">执行详情</a> ${a.plan?`<a href="${esc(a.plan)}">冻结计划</a>`:''}</details>`;
}

export function renderReport(r){
  const cases=r.cases.map(c=>`<article><div class="row"><strong>${esc(c.id)}&emsp;${esc(c.description===c.id?'':c.description)}</strong><small>${role(c.scope)}</small></div>
${c.links.map(l=>`<p><a href="#a${esc(l.attempt)}">#${esc(l.attempt)} · ${role(l.role)}</a>&emsp;执行 ${badge(l.assertions?l.attemptStatus:l.status)}
${l.assertions?'&emsp;关联断言 '+badge(l.status):''}
${(l.assertions??[]).map(i=>`<a href="#a${esc(l.attempt)}-${esc(i)}">步骤 ${esc(i)}</a>`).join('&emsp;')}</p>`).join('')||'<small>没有关联执行记录</small>'}</article>`).join('');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src file:; media-src file:; style-src 'unsafe-inline'; script-src 'nonce-taphound'; base-uri 'none'; form-action 'none'">
<title>TapHound · ${esc(r.task)}</title><style>${style}</style><script nonce="taphound">${script}</script></head>
<body><header><div><small>TAPHOUND&emsp; /&emsp; ${esc(r.skill)}&emsp; /&emsp; 验收报告</small>
<h1>${esc(r.task)}</h1><div class="row">${badge(r.verdict)} ${esc(r.finishedAt)}&emsp;·&emsp;${r.attempts.length} 次执行&emsp;·&emsp;${r.totalMs==null?'耗时未知':(r.totalMs/1000).toFixed(1)+' s'}</div></div></header>
<main><p>${esc(r.summary)}</p><div class="grid">${r.gates.map(g=>`<article><div class="row"><strong>${gateNames[g.id]}</strong>${badge(g.status)}</div><p class="sub">${esc(g.summary)}</p>${g.id==='existing-tests'&&r.testTotals?.reports?`<small>共 ${esc(r.testTotals.tests)} 项 · ${esc(r.testTotals.passed)} 通过 · ${esc(r.testTotals.skipped)} 跳过</small>`:''}</article>`).join('')}</div>
${r.gaps.map(g=>`<aside>${esc(g)}</aside>`).join('')}
<h2>测试场景</h2><p class="sub">场景显示关联执行或断言的结果。整体验收以页首封存结论为准。</p>${cases}
${r.expectations.length?'<h2>业务预期与证据</h2>':''}
${r.expectations.map(e=>`<article><strong>${esc(e.id)} · ${esc(e.when)}</strong><p>${esc(e.then)}</p>
${e.assertions.map(a=>`<p>Agent 记录 <a href="#a${esc(a.attempt)}">#${esc(a.attempt)}</a> ${badge(a.status)} <small>证据强度 ${esc(a.strength)}${a.strength==='proxy'?'（间接信号，无法单独证明业务结果）':''}</small> ${esc(a.summary)}</p>`).join('')}
${r.missingLinks.includes(e.id)?'<aside>缺少有效证据关联</aside>':''}</article>`).join('')}
<h2>操作与复现步骤</h2><p class="sub">步骤编号从 0 开始，与冻结计划一致。点击场景链接可定位到相应步骤。</p>
${r.attempts.map(attempt).join('')||'<p>本次未记录执行。</p>'}
<footer><a href="summary.md">原始摘要</a>&emsp;<a href="report.json">报告 JSON</a>&emsp;<a href="feedback.zip">反馈包</a>
<p class="sub">仅供本地复核。分享前请检查业务数据、截图与日志。可选媒体过期后会自动清理。</p></footer></main></body></html>`;
}
