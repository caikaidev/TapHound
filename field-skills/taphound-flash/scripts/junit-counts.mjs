// Aggregate sibling suites once. A parent's declared totals already include its children.
// Only the JUnit counting vocabulary is supported; reject ambiguous aggregates.
export function junitCounts(xml) {
  const stack=[];
  const fail=()=>{throw Object.assign(Error('Unbalanced or inconsistent JUnit suite counts'),{code:'TEST_REPORT_UNRECOGNIZED'});};
  let result;
  const tags=xml.matchAll(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\s*(\/?)\s*(testsuites|testsuite|testcase|failure|error|skipped)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/g);
  for(const [,close,name,attrs] of tags){
    if(!name)continue;
    if(!['testsuites','testsuite'].includes(name)){
      const parent=stack.at(-1);
      if(!close && parent){
        if(name==='testcase')parent.cases++;
        else if(name==='skipped')parent.skipped++;
        else parent.failures++;
      }
      continue;
    }
    if(!close){
      if(result)fail();
      stack.push({name,attrs,tests:0,failures:0,skipped:0,cases:0,children:0});
      if(!/\/\s*$/.test(attrs))continue;
    }
    const current=stack.pop();
    if(!current || current.name!==name)fail();
    const attr=key=>{
      const value=current.attrs.match(new RegExp('\\s'+key+'\\s*=\\s*["\\x27]([^"\\x27]*)["\\x27]'))?.[1];
      if(value===undefined)return undefined;
      if(!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))fail();
      return Number(value);
    };
    const observed=current.tests+current.cases;
    const declared=attr('tests');
    if(declared===undefined && !observed && !current.children)fail();
    const tests=declared??observed;
    const failures=Math.max(current.failures,(attr('failures')??0)+(attr('errors')??0));
    const skipped=Math.max(current.skipped,attr('skipped')??0);
    // A summary may omit all details, but partial details cannot prove extra passes.
    if(((current.children || current.cases) && observed!==tests) || failures+skipped>tests)fail();
    const parent=stack.at(-1);
    if(parent){
      parent.tests+=tests;
      parent.failures+=failures;
      parent.skipped+=skipped;
      parent.children++;
    }else result={tests,failures,skipped,passed:tests-failures-skipped};
  }
  if(stack.length)fail();
  return result;
}
