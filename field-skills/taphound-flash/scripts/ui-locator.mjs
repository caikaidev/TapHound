/** Shared deterministic UI locator for Flash (ADB), Mobile MCP and Appium.
 * One semantic selector + explicit match mode; never choose between ambiguous matches.
 * XML UIAutomator page source only; no browser DOM or visual guesswork.
 */
const MODES = new Set(['exact', 'prefix', 'contains', 'regex']);
const KEYS = ['id', 'text', 'desc'];
const invalid = (message) => Object.assign(new Error(message), {code: 'PLAN_INVALID'});
export function validateTarget(target) {
  if (!target || typeof target !== 'object' || Array.isArray(target)) throw invalid('Target must be an object');
  const keys = Object.keys(target).filter(key => KEYS.includes(key));
  const mode = target.match ?? 'exact';
  if (keys.length !== 1 || Object.keys(target).some(key => ![...KEYS, 'match'].includes(key))
      || typeof target[keys[0]] !== 'string' || !target[keys[0]]
      || !MODES.has(mode)) throw invalid('Target needs exactly one id/text/desc and optional match exact|prefix|contains|regex');
  if (mode === 'regex') {
    if (target[keys[0]].length > 512) throw invalid('Target regex is too long');
    try { new RegExp(target[keys[0]]); } catch { throw invalid('Invalid target regex'); }
  }
  return target;
}
const decode = value => String(value).replace(/&(#x[0-9a-f]+|#\d+|quot|apos|lt|gt|amp);/gi, (matched, name) => {
  const named = {quot:'"', apos:"'", lt:'<', gt:'>', amp:'&'};
  if (!name.startsWith('#')) return named[name.toLowerCase()] ?? matched;
  const n = name[1]?.toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
  return Number.isInteger(n) && n >= 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : matched;
});
function attributes(token) {
  const result = {};
  for (const match of token.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) result[match[1]] = decode(match[2] ?? match[3] ?? '');
  return result;
}
export function parseUiXml(xml, packageName, {appium=false,includeOtherPackages=false}={}) {
  if (typeof xml !== 'string' || !(appium ? /<[^!?/][^>]*>/.test(xml) : /<(?:hierarchy|node)\b/.test(xml))) throw Object.assign(new Error('Invalid UI hierarchy XML'), {code:'UI_DUMP_FAILED'});
  const roots = [], stack = [];
  const malformed = () => Object.assign(new Error('Incomplete or unbalanced UI hierarchy'), {code:'UI_DUMP_FAILED'});
  const tokens=xml.matchAll(/<\/?([A-Za-z_][\w.$:-]*)(?=[\s/>])[^>]*>/g);
  let sawRoot = false;
  for (const found of tokens) {
    const [token,tag] = found;
    if (!appium && tag!=='hierarchy' && tag!=='node') throw malformed();
    if (token.startsWith('</')) {
      if (stack.pop()?.tag !== tag) throw malformed();
      continue;
    }
    if (!stack.length) {
      if (sawRoot) throw malformed();
      sawRoot = true;
    }
    if (tag==='hierarchy') {
      if (!token.endsWith('/>')) stack.push({tag});
      continue;
    }
    const parent = stack.at(-1)?.element;
    const attr = attributes(token);
    const nums = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(attr.bounds ?? '');
    const bounds = nums ? nums.slice(1).map(Number) : undefined;
    const element = {
      id: attr['resource-id'] ?? '', text: attr.text ?? '', desc: attr['content-desc'] ?? '',
      pkg: attr.package || parent?.pkg || '', enabled: attr.enabled !== 'false', clickable: attr.clickable === 'true',
      visible: parent?.visible !== false && attr.displayed !== 'false' && attr['visible-to-user'] !== 'false',
      bounds, parent, children: []
    };
    if (element.parent) element.parent.children.push(element); else roots.push(element);
    if (!token.endsWith('/>')) stack.push({tag,element});
  }
  if (stack.length || roots.length === 0) throw Object.assign(new Error('Invalid or empty UI hierarchy'), {code:'UI_DUMP_FAILED'});
  const nodes = [];
  const walk = element => { nodes.push(element); element.children.forEach(walk); };
  roots.forEach(walk);
  if (packageName && nodes.some(node=>node.pkg) && !nodes.some(node=>node.pkg===packageName && node.visible)) {
    throw Object.assign(new Error(`Hierarchy contains no visible nodes for ${packageName}`),{code:'UI_DUMP_FAILED'});
  }
  return packageName && !includeOtherPackages ? nodes.filter(node=>!node.pkg || node.pkg===packageName) : nodes;
}
// A launcher can own both an APPLICATION window and system navigation controls.
// Keep every window in the frame for diagnostics and competing-point checks.
function belongsToApp(element, packageName) {
  if (!packageName) return true;
  if (element.resourcePackage !== undefined && element.resourcePackage !== packageName) return false;
  if (element.windowType !== undefined &&
      (element.windowType !== 'APPLICATION' || element.windowPackage !== packageName)) return false;
  return !element.pkg || element.pkg === packageName;
}
// Flat MCP lists can omit all package IDs. Once a frame exposes ownership,
// anonymous wrappers cannot establish that the requested app is visible.
export function hasAppContent(nodes, pkg) {
  // A framework-only dialog may coexist with a scoped activity. Ignoring it
  // would let the underlying page prove a false absence or optional skip.
  if (nodes.some(node => node.visible !== false && node.resourcePackage === null
    && (node.id || node.text || node.desc || node.clickable))) return false;
  const scoped = pkg && nodes.some(node => node.pkg);
  return nodes.some(node => node.visible !== false && belongsToApp(node, pkg)
    && (!scoped || node.pkg === pkg) && (node.id || node.text || node.desc));
}
export function targetMatches(element, target, packageName) {
  validateTarget(target);
  if (element.visible === false) return false;
  if (!belongsToApp(element,packageName)) return false;
  const key = KEYS.find(name => target[name] !== undefined);
  const desired = target[key];
  const actual = String(element[key] ?? '');
  const match = target.match ?? 'exact';
  // Android resource-id may include an application namespace, but class name or arbitrary suffix must not match.
  const candidates = key === 'id' ? [actual, actual.includes(':id/') ? actual.slice(actual.indexOf(':id/')+4) : actual] : [actual];
  return candidates.some(value => match === 'exact' ? value === desired
    : match === 'prefix' ? value.startsWith(desired)
    : match === 'contains' ? value.includes(desired)
    : new RegExp(desired).test(value));
}
export function selectMatches(elements, target, packageName) {
  return elements.filter(element => targetMatches(element, target, packageName));
}
export function coordinateMatches(nodes, target, packageName) {
  return selectMatches(nodes,target,packageName).map(element => ({element,nodes}));
}
export function centerOf(element, {requireClickable=true, viewport} = {}) {
  if (element.enabled === false) throw Object.assign(new Error('Element is disabled'), {code:'TARGET_DISABLED'});
  const chain = []; for (let n=element; n; n=n.parent) chain.push(n);
  const clickable = chain.find(n => n.clickable);
  if (requireClickable && !clickable) throw Object.assign(new Error('Target has no clickable ancestor'), {code:'NOT_CLICKABLE'});
  if (clickable?.enabled === false) throw Object.assign(new Error('Clickable ancestor is disabled'), {code:'TARGET_DISABLED'});
  const rect = element.bounds ?? clickable?.bounds;
  if (!rect || rect.length !== 4 || rect[0] >= rect[2] || rect[1] >= rect[3] || !rect.every(Number.isFinite)) throw Object.assign(new Error('Invalid target bounds'), {code:'TARGET_UNAVAILABLE'});
  let [left,top,right,bottom] = rect;
  for (const n of chain) if (n.bounds?.length===4) {
    left=Math.max(left,n.bounds[0]);top=Math.max(top,n.bounds[1]);right=Math.min(right,n.bounds[2]);bottom=Math.min(bottom,n.bounds[3]);
  }
  if (viewport) { left=Math.max(0,left);top=Math.max(0,top);right=Math.min(viewport.width,right);bottom=Math.min(viewport.height,bottom); }
  if (left >= right || top >= bottom) throw Object.assign(new Error('Element has no visible bounds'), {code:'TARGET_UNAVAILABLE'});
  return {x:Math.floor((left+right)/2),y:Math.floor((top+bottom)/2)};
}

function describeNode({id,text,desc,bounds}) {
  return { ...(id ? {id} : {}), ...(text ? {text} : {}), ...(desc ? {desc} : {}), bounds };
}

function coversPoint(node, {x,y}) {
  if (!node.bounds) return false;
  for (let item = node; item; item = item.parent) {
    if (item.visible === false) return false;
    if (!item.bounds) continue;
    const [left,top,right,bottom] = item.bounds;
    if (x < left || x >= right || y < top || y >= bottom) return false;
  }
  return true;
}

// The point and competing targets must come from the very same hierarchy.
export function coordinateTap({element,nodes}, {requireClickable=true, flat=false} = {}) {
  const tap = {method:'coordinates', boundsSource:'accessibility', matched:describeNode(element)};
  try {
    tap.point = centerOf(element,{requireClickable});
    const ancestors = new Set();
    for (let node = element; node; node = node.parent) ancestors.add(node);
    const owner = [...ancestors].find(node => node.clickable === true);
    if (owner && owner !== element) tap.clickableAncestor = describeNode(owner);
    const competing = nodes.filter(node => {
      if (ancestors.has(node) || node.enabled === false || node.visible === false) return false;
      // Flat MCP lists do not attest parentage or clickability for every named element.
      const possibleTarget = node.clickable === true || (flat && node.clickable !== false && (node.id || node.text || node.desc));
      return possibleTarget && coversPoint(node,tap.point);
    });
    if (competing.length) {
      tap.competitorCount = competing.length;
      tap.competitors = competing.slice(0,3).map(describeNode);
      throw Object.assign(new Error('The tap point is also covered by another possible target'), {code:'TAP_POINT_AMBIGUOUS'});
    }
    return tap;
  } catch (error) {
    error.tap = {...tap,outcome:'blocked'};
    throw error;
  }
}

export async function dispatchTap(tap, send) {
  try { await send(tap); }
  catch (cause) {
    throw Object.assign(new Error(cause?.message ?? String(cause), {cause}), {
      code:'TAP_DISPATCH_UNCONFIRMED', tap:{...tap,outcome:'unconfirmed',driverCode:cause?.code}
    });
  }
  return {...tap,outcome:'acknowledged'};
}
export function targetXpath(target, packageName) {
  validateTarget(target);
  const key = KEYS.find(name => target[name] !== undefined), mode=target.match ?? 'exact';
  if (mode === 'regex') return null; // XPath 1.0 has no regex; use hierarchy + coordinate actions.
  const attr = key === 'id' ? 'resource-id' : key === 'desc' ? 'content-desc' : 'text';
  const literal = value => !value.includes("'") ? `'${value}'` : !value.includes('"') ? `"${value}"` : `concat(${value.split("'").map(x=>`'${x}'`).join(',"\'",')})`;
  const predicate = value => mode === 'exact' ? `@${attr}=${literal(value)}` : mode === 'prefix' ? `starts-with(@${attr},${literal(value)})` : `contains(@${attr},${literal(value)})`;
  const raw = target[key];
  const selector = key === 'id' ? `(${predicate(raw)} or ${predicate(`${packageName}:id/${raw}`)})` : predicate(raw);
  const visible = "not(ancestor-or-self::*[@displayed='false' or @visible-to-user='false'])";
  const scope = packageName ? ` and (not(@package) or @package='' or @package=${literal(packageName)})` : '';
  return `//*[${selector} and ${visible}${scope}]`;
}
