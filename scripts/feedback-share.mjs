// Render only the analyzer's validated categories, local ordinals and measurements.
// Never accept archive records, filenames, free text, stable identifiers or digests here.
const ms=value=>Number.isFinite(value)&&value>=0?value+' ms':'未测';
const phaseNames={
  build:'构建',install:'安装','target-validation':'目标验证',regression:'回归','existing-tests':'既有测试',
  verification:'验证',retry:'重试',other:'其他',requirements:'需求','source-analysis':'源码分析',
  planning:'计划',coding:'编码',diagnosis:'诊断',review:'复核',preparation:'准备'
};

function reads(count){
  return Number.isSafeInteger(count)&&count>=0?count+' 次':'未测';
}

function phaseName(key){
  return Object.hasOwn(phaseNames,key)?phaseNames[key]:'其他';
}

function phases(times){
  return Object.entries(times).sort((a,b)=>b[1]-a[1]).map(([key,value])=>
    phaseName(key)+' '+ms(value)).join('，');
}

function limited(rows,limit,format){
  const lines=rows.slice(0,limit).map(format);
  if(rows.length>limit)lines.push('另有 '+(rows.length-limit)+' 条未列出');
  return lines.join('，');
}

function stepLine(step){
  const cost=['reads','readMs','parseMs','locateMs','inputMs'].filter(k=>step[k]!==null)
    .map(k=>k+'='+step[k]).join(' ');
  return '#'+step.attempt+'/'+(step.index??'?')+' '+step.action+' '+ms(step.durationMs)+
    (step.error?' '+step.error:'')+(cost?' ('+cost+')':'')+(step.source==='summary'?' [摘要]':'');
}

function failureLabel(c,f,step=null){
  return '#'+f.id+(step===null?'':'/'+step)+(c.status==='FIXED'&&c.reproduction.red===f.id?'（已确认复现 RED）':'');
}

function diagnostics(c,id){
  const matches=row=>!id||row.id===id;
  const failures=c.failures.filter(matches);
  const sessions=c.sessions.filter(matches);
  const steps=c.steps.filter(s=>!id||s.attempt===id);
  const probes=sessions.flatMap(s=>s.probes.map(p=>
    '#'+s.id+' '+(p.backend??'未知')+' '+p.code+(s.fallback&&!p.warning&&p.backend!==s.selected?' → '+s.selected:'')));
  const errors=steps.filter(s=>s.error);
  const slow=steps.filter(s=>!s.error&&s.durationMs!==null).sort((a,b)=>b.durationMs-a.durationMs);
  const lines=[];
  if(failures.length)lines.push('未通过尝试 '+limited(failures,5,f=>
    failureLabel(c,f,f.step)+' '+f.status+' '+f.domain+' '+f.code));
  if(probes.length)lines.push('探测记录 '+limited(probes,4,p=>p));
  if(errors.length)lines.push('步骤错误 '+limited(errors,3,stepLine));
  for(const step of slow.slice(0,id?5:3))lines.push('慢步骤 '+stepLine(step));
  return lines;
}

function portion(value,total){
  return Number.isFinite(value)&&value>=0&&total>0?'（'+(100*value/total).toFixed(1)+'%）':'';
}

function elapsed(value){
  if(!Number.isFinite(value)||value<60000)return ms(value);
  const seconds=Math.round(value/1000);
  return ms(value)+' ≈ '+Math.floor(seconds/60)+' 分 '+seconds%60+' 秒';
}

function testLine(test){
  const parts=['既有测试 #'+test.id+' '+ms(test.durationMs),'命令 '+ms(test.commandMs)];
  if(test.reports!==null)parts.push('保存报告 '+test.reports+' 份');
  if(test.gradle){
    const g=test.gradle;
    parts.push('Gradle --tests '+g.filters+' 次');
    if(g.rerunTasks)parts.push('--rerun-tasks');
    if(g.rerun)parts.push('--rerun');
    if(g.noBuildCache)parts.push('--no-build-cache');
  }
  return parts.join('，');
}

function timingLines(c){
  const t=c.timing;
  const lines=['建案到判定 '+elapsed(t.totalMs)+'，尝试内 '+ms(t.insideMs)+'，间隔 '+ms(t.outsideMs)+
    '，其中未归因 '+ms(t.unattributedMs)+portion(t.unattributedMs,t.totalMs)+'，导出 '+ms(c.exportMs)];
  const gaps=c.gaps.filter(g=>g.unattributedMs>0).sort((a,b)=>b.unattributedMs-a.unattributedMs);
  for(const gap of gaps.slice(0,3)){
    const start=gap.after?'#'+gap.after:'建案',end=gap.before?'#'+gap.before:'判定';
    const phases=[gap.after,gap.before].filter(Boolean).map(id=>phaseName(t.attempts.find(a=>a.id===id)?.phase));
    lines.push('间隔 '+start+' → '+end+' 共 '+ms(gap.durationMs)+'，未归因 '+elapsed(gap.unattributedMs)+
      (phases.length?'（相邻尝试阶段 '+phases.join(' → ')+'）':''));
  }
  if(t.declaredWork.reportedMs)lines.push('间隔内已标记 '+phases(t.declaredWork.phaseMs));
  if(t.declaredWork.unmatched)lines.push('未配对的阶段事件 '+t.declaredWork.unmatched+' 条');
  if(t.attempts.length){
    const longest=t.attempts.reduce((a,b)=>a.durationMs>=b.durationMs?a:b);
    lines.push('最长尝试 #'+longest.id+' '+phaseName(longest.phase)+' '+elapsed(longest.durationMs)+portion(longest.durationMs,t.totalMs));
  }
  if(c.existingTests.length){
    const longest=c.existingTests.reduce((a,b)=>a.durationMs>=b.durationMs?a:b);
    lines.push('最长'+testLine(longest));
  }
  if(c.sessions.length){
    const selected=[...new Set(c.sessions.map(s=>s.selected).filter(Boolean))];
    const measured=c.sessions.filter(s=>s.reads>0&&s.readMs!==null);
    const count=measured.reduce((n,s)=>n+s.reads,0);
    const mean=count?Math.round(measured.reduce((n,s)=>n+s.readMs,0)/count):null;
    lines.push('实测后端 '+(selected.join(' / ')||'未选中')+
      '，回退 '+c.sessions.filter(s=>s.fallback).length+' 次，UI 读取 '+reads(t.uiReads)+'，耗时 '+ms(t.uiReadMs)+
      portion(t.uiReadMs,t.totalMs)+'，平均每次读取 '+ms(mean)+'，预检 '+ms(t.uiPreflightMs)+'，采证 '+ms(t.deviceCaptureMs));
  }
  return lines;
}

function attemptLines(c,id){
  const attempt=c.timing.attempts.find(a=>a.id===id);
  if(!attempt&&!c.timing.unmeasured.includes(id))throw Error('Unknown attempt');
  const session=c.sessions.find(s=>s.id===id);
  const failure=c.failures.find(f=>f.id===id);
  const lines=['尝试 #'+id+' · '+(failure?.status??'passed')];
  if(attempt){
    lines.push(phaseName(attempt.phase)+' '+ms(attempt.durationMs)+'，此前间隔 '+ms(attempt.gapBeforeMs));
    const costs=Object.entries(attempt.timingsMs).map(([key,value])=>key+'='+ms(value));
    if(costs.length)lines.push('分项 '+costs.join('，'));
    const test=c.existingTests.find(row=>row.id===id);
    if(test)lines.push(testLine(test));
  }else lines.push('本次尝试缺少完整计时');
  if(session){
    lines.push('后端请求 '+(session.requested??'未知')+'，选中 '+(session.selected??'未记录')+
      '，连接 '+ms(session.connectMs)+'，UI 读取 '+reads(session.reads)+'，耗时 '+ms(session.readMs));
    if(session.candidates.length)lines.push('候选 '+limited(session.candidates,3,p=>
      (p.backend??'未知')+' '+ms(p.durationMs)+(p.selected?' 已选中':' 未选中')));
  }
  if(session?.recommendation)lines.push('测速推荐 '+session.recommendation);
  if(c.missingSteps.includes(id))lines.push('缺少完整步骤日志');
  if(c.missingCapture.includes(id))lines.push('预检或采证耗时不完整');
  return [...lines,...diagnostics(c,id)];
}

function caseLines(c){
  const t=c.timing,g=c.gates,coverage=c.coverage;
  const lines=[
    '门禁 · 目标 '+g.target+'，既有测试 '+g['existing-tests']+'，回归 '+g.regression,
    '证据 · 判定 '+c.verdictEvidenceStatus+'，计时 '+c.performanceEvidenceStatus+'，诊断 '+c.diagnosticEvidenceStatus,
    coverage.expected?'预期 '+coverage.expected+' 项，缺少证据关联 '+coverage.missing+' 项':'未记录业务预期',
    ...timingLines(c),
    '尝试 '+t.attemptCount+' 次，未计时 '+t.unmeasured.length+' 次，声明重试 '+t.retryCount+
      ' 次，失败后重复 '+t.repeatedAfterFailureCount+' 次，门禁拒绝 '+t.gateFailures.count+' 次'
  ];
  if(coverage.expected){
    const {assertions}=coverage;
    const strength=['direct','composite','proxy',null].map(kind=>
      (kind??'未评估或未知')+' '+assertions.filter(a=>a.strength===kind).length);
    lines.push('各预期最后一次断言的证据强度（执行方声明） '+strength.join('，'));
    if(coverage.missing)lines.push('缺失预期序号 '+limited(assertions.filter(a=>!a.linked),8,
      a=>'#'+a.ordinal+'（'+(a.strength??'未评估或未知')+'）'));
  }
  if(c.reproduction.red)lines.push('复现 #'+c.reproduction.red+(c.reproduction.green?'，复验 #'+c.reproduction.green:''));
  if(t.attempts.length)lines.push('阶段 '+phases(t.phaseMs));
  const repeats=t.attempts.filter(a=>a.repeatedAfter);
  if(repeats.length)lines.push('相同计划或命令再次执行 '+limited(repeats,5,a=>
    '#'+a.repeatedAfter+' → #'+a.id+(c.status==='FIXED'&&a.repeatedAfter===c.reproduction.red&&a.id===c.reproduction.green?'（RED → GREEN）':'')));
  if(c.missingSteps.length)lines.push('缺少完整步骤日志 '+limited(c.missingSteps,5,id=>'#'+id));
  if(c.missingCapture.length)lines.push('预检或采证耗时不完整 '+limited(c.missingCapture,5,id=>'#'+id));
  return [...lines,...diagnostics(c)];
}

export function shareReport(cases,groups,attempts=[]){
  const lines=['# TapHound 本地分析摘要',''];
  if(cases.length===1){
    const c=cases[0];
    lines.push('Field '+c.revision+' · '+c.skill+' · '+c.status,'',
      ...(attempts.length?attempts.flatMap(id=>attemptLines(c,id)):caseLines(c)).map(line=>'- '+line));
  }else{
    lines.push('共 '+cases.length+' 个案例。成功耗时只统计 PASS 和 FIXED。','');
    for(const g of groups){
      lines.push('- '+g.group+' · 成功 '+g.successful+'/'+g.cases+'，成功耗时中位数 '+ms(g.successfulJournalMedianMs)+
        '，全部耗时中位数 '+ms(g.allJournalMedianMs)+'，计时不完整 '+g.partialTimings+'，重试 '+g.retries+'，回退 '+g.fallbacks+'，平均读取 '+ms(g.meanReadMs));
      lines.push('  - '+Object.entries(g.statusCounts).map(([k,v])=>k+' × '+v).join('，'));
    }
    const failures=cases.flatMap(c=>c.failures.map(f=>'案例 '+c.id+' '+failureLabel(c,f)+' '+f.domain+' '+f.code));
    if(failures.length)lines.push('- 未通过尝试 '+limited(failures,6,f=>f));
    for(const c of cases){
      lines.push('','## 案例 '+c.id+' · '+c.skill+' · '+c.status+' · Field '+c.revision+' · 计时 '+c.performanceEvidenceStatus,'',
        ...timingLines(c).map(line=>'- '+line));
    }
  }
  lines.push('','占比以建案到判定为分母，分项可能重叠。未归因间隔可能含等待、中断或未计时尝试。业务语义和请求到答复的总耗时需另行核对。');
  return lines.join('\n')+'\n';
}
