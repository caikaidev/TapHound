// Field plans do not select a display. A global summary or another display's
// resumed app cannot establish foreground on the default display.
export function defaultDisplayActivity(dump, packageName) {
  const sectioned = /^\s*Display\s+#/m.test(dump);
  let selected = !sectioned;
  let foreground;
  for (const line of dump.split(/\r?\n/)) {
    if (/^\s*Display\s+#/.test(line)) {
      selected = /^\s*Display\s+#0(?=[:\s]|$)/.test(line);
      continue;
    }
    if (!selected || !/^\s*(?:topResumedActivity|mResumedActivity)\s*[:=]/.test(line)) continue;
    const match = /(?:^|[\s:=])([A-Za-z][\w.]*)\/([\w.$]+)(?=[\s}]|$)/.exec(line);
    if (!match) continue;
    const [, pkg, name] = match;
    const activity = name.startsWith('.') ? pkg + name : name;
    if (foreground && (foreground.pkg !== pkg || foreground.activity !== activity)) {
      throw Object.assign(new Error('Conflicting foreground Activities on the default display'), {code:'ACTIVITY_UNAVAILABLE'});
    }
    foreground = {pkg, activity};
  }
  if (!foreground) {
    throw Object.assign(new Error('Cannot determine foreground Activity on the default display'), {code:'ACTIVITY_UNAVAILABLE'});
  }
  if (foreground.pkg !== packageName) {
    throw Object.assign(new Error('Expected ' + packageName + ', found ' + foreground.pkg + ' on the default display'), {code:'LEFT_APP'});
  }
  return foreground.activity;
}
