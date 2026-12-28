#!/usr/bin/env node
/**
 * Sidebar split above the workspace/projects region:
 * - drag up: compress nav, grow workspace region
 * - drag down: restore nav, shrink workspace region
 * - on release: lock BOTH pane heights in px (no leftover blank in the scrollport)
 * - double-click: reset to official layout
 *
 * Official scrollport grid (dsh-client-ui-sidebar):
 *   rows = 8px | max-content(nav) | 2px | max-content(region)
 *   ::before/::after paint the 8px/2px gutters; <nav> + regionArea are the only children.
 *
 * Binds on [data-sidebar-scrollport] itself (not WorkspaceBrowser-only), so the
 * handle still works when another plugin fills sidebar.workspaces.
 *
 * Patches @deepseek-ai/dsh-client-ui-workspace (pinned DSH 0.2.2-rc.5 class hash)
 * only to inject the boot + CSS; the seam markers remain the official ones.
 *
 * Usage:
 *   node scripts/praxis/patch-workspace-session-resize.mjs <profile-root>
 *   node scripts/praxis/patch-workspace-session-resize.mjs --self-test
 */
import { existsSync, globSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { resolveProfilePackageFile } from './resolve-profile-module.mjs'

const PACKAGE_NAME = '@deepseek-ai/dsh-client-ui-workspace'
const MARKER = '/* praxis-workspace-session-resize:v12 */'
const BOOT_MARKER = '/* praxis-workspace-session-resize-boot:v12 */'
const ROOT_RULE = '.bhn1Oq_root:not(.bhn1Oq_rail){flex:none;max-height:100cqh}'
const ROOT_RULE_PATCHED = `${MARKER}.bhn1Oq_root:not(.bhn1Oq_rail){flex:none;max-height:100cqh}[data-sidebar-scrollport]>[data-praxis-workspace-region]{position:relative!important}[data-sidebar-scrollport][data-praxis-workspace-split]{overflow:hidden!important;grid-template-rows:8px var(--praxis-upper-height,max-content) 2px var(--praxis-workspace-height,minmax(140px,1fr))!important;align-content:start!important}[data-sidebar-scrollport][data-praxis-workspace-split]>[data-praxis-workspace-region]{min-height:0!important;height:100%!important;max-height:none!important;overflow:hidden!important;display:flex!important;flex-direction:column!important}[data-sidebar-scrollport][data-praxis-workspace-split]>[data-praxis-workspace-region]>*:not([data-praxis-workspace-resize-handle]){flex:1 1 auto!important;min-height:0!important;max-height:none!important;height:auto!important}[data-sidebar-scrollport][data-praxis-workspace-split]>[data-praxis-workspace-upper]{height:100%!important;max-height:100%!important;margin-bottom:0!important;padding-bottom:8px;overflow-x:hidden;overflow-y:auto;min-height:0;overscroll-behavior:contain;box-sizing:border-box}[data-sidebar-scrollport][data-praxis-workspace-split] .bhn1Oq_root:not(.bhn1Oq_rail){flex:1 1 auto!important;min-height:0;max-height:none;height:100%!important;box-sizing:border-box;overflow:hidden}[data-sidebar-scrollport][data-praxis-workspace-split] .bhn1Oq_root:not(.bhn1Oq_rail) [data-sidebar-list-area]{overflow-y:auto!important;min-height:0;flex:1;justify-content:flex-start;align-content:flex-start}[data-sidebar-scrollport][data-praxis-workspace-split] .bhn1Oq_root:not(.bhn1Oq_rail) [data-sidebar-list-area] .bhn1Oq_treeBody,[data-sidebar-scrollport][data-praxis-workspace-split] .bhn1Oq_root:not(.bhn1Oq_rail) [data-sidebar-list-area] .bhn1Oq_list,[data-sidebar-scrollport][data-praxis-workspace-split] .bhn1Oq_root:not(.bhn1Oq_rail) [data-sidebar-list-area] .bhn1Oq_groupSection{flex:none!important;height:auto!important;min-height:0;justify-content:flex-start}[data-praxis-workspace-resize-handle]{position:absolute;top:-6px;left:0;right:0;height:16px;z-index:5;cursor:row-resize;touch-action:none;background:transparent;flex:none!important}[data-praxis-workspace-resize-handle]::after{content:"";position:absolute;left:18%;right:18%;top:7px;height:2px;border-radius:1px;background:var(--dsw-alias-border-l3);opacity:.85;transition:background-color .12s ease,opacity .12s ease}[data-praxis-workspace-resize-handle]:hover::after,[data-praxis-workspace-resize-handle]:focus-visible::after,[data-praxis-workspace-resize-handle][data-active]::after{background:var(--dsw-alias-border-l1);opacity:1}[data-praxis-workspace-resize-handle]:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}`

const BOOT = `${BOOT_MARKER}
(function praxisWorkspaceSessionResize(){
  if(typeof document===\`undefined\`)return;
  const KEY=\`praxis.sidebar.workspaceSplit.v12\`;
  const PREV_KEY=\`praxis.sidebar.workspaceSplit.v11\`;
  const OLD_KEYS=[\`praxis.sidebar.workspaceSplit.v10\`,\`praxis.sidebar.workspaceSplit.v9\`,\`praxis.sidebar.workspaceSplit.v8\`,\`praxis.sidebar.workspaceUpperMax.v7\`,\`praxis.sidebar.workspaceUpperMax.v6\`,\`praxis.sidebar.workspaceUpperMax.v5\`,\`praxis.sidebar.workspaceUpperMax.v4\`,\`praxis.sidebar.workspaceUpperMax.v3\`,\`praxis.sidebar.workspaceSplitHeight\`,\`praxis.sidebar.workspaceRegionHeight\`];
  const MIN_WORKSPACE=160;
  const MIN_UPPER=48;
  const TOP_GAP=8;
  const MID_GAP=2;
  const GRID_CHROME=TOP_GAP+MID_GAP;
  const installed=new WeakSet();
  const desiredUpperByHost=new WeakMap();
  try{for(const key of OLD_KEYS)localStorage.removeItem(key)}catch(_e){}
  function regionOf(host){
    const kids=[...host.children].filter(node=>node.nodeType===1&&!node.hasAttribute(\`data-praxis-workspace-resize-handle\`));
    if(kids.length===0)return null;
    const named=kids.find(node=>node.hasAttribute(\`data-praxis-workspace-region\`));
    if(named)return named;
    const nonNav=kids.find(node=>node.tagName!==\`NAV\`);
    return nonNav||kids[kids.length-1];
  }
  function upperNodes(host,region){
    return [...host.children].filter(node=>node!==region&&node.nodeType===1&&!node.hasAttribute(\`data-praxis-workspace-resize-handle\`));
  }
  function naturalNodeHeight(node){
    const cs=getComputedStyle(node);
    const borderTop=Number.parseFloat(cs.borderTopWidth)||0;
    const borderBottom=Number.parseFloat(cs.borderBottomWidth)||0;
    const padTop=Number.parseFloat(cs.paddingTop)||0;
    const padBottom=Number.parseFloat(cs.paddingBottom)||0;
    const splitPadBottom=node.hasAttribute(\`data-praxis-workspace-upper\`)
      ?padBottom
      :Math.max(padBottom,Number.parseFloat(cs.marginBottom)||0);
    const rect=node.getBoundingClientRect();
    let contentBottom=padTop;
    let found=false;
    for(const child of node.children){
      if(child.nodeType!==1)continue;
      const childCs=getComputedStyle(child);
      if(childCs.display===\`none\`||childCs.position===\`absolute\`||childCs.position===\`fixed\`)continue;
      const childRect=child.getBoundingClientRect();
      if(childRect.height===0&&childRect.width===0)continue;
      const marginBottom=Number.parseFloat(childCs.marginBottom)||0;
      const bottom=childRect.bottom+marginBottom-rect.top-borderTop+node.scrollTop;
      if(bottom>contentBottom)contentBottom=bottom;
      found=true;
    }
    if(!found){
      const extraMargin=node.hasAttribute(\`data-praxis-workspace-upper\`)?0:(Number.parseFloat(cs.marginBottom)||0);
      return Math.ceil(Math.max(0,node.scrollHeight+borderTop+borderBottom+extraMargin-0.01));
    }
    return Math.ceil(Math.max(0,borderTop+contentBottom+splitPadBottom+borderBottom-0.01));
  }
  function naturalUpperHeight(host,region){
    const uppers=upperNodes(host,region);
    if(uppers.length===0)return 0;
    let total=0;
    for(const node of uppers)total+=naturalNodeHeight(node);
    return total;
  }
  function expandSessionRows(host){
    const region=regionOf(host);
    if(!region)return;
    const buttons=region.querySelectorAll(\`button\`);
    for(const button of buttons){
      const text=button.textContent||\`\`;
      if(/^展开其余\\s*\\d+/.test(text.trim())){
        button.click();
        break;
      }
    }
  }
  function clearSplit(host){
    desiredUpperByHost.delete(host);
    const region=regionOf(host);
    delete host.dataset.praxisWorkspaceSplit;
    host.style.removeProperty(\`--praxis-upper-height\`);
    host.style.removeProperty(\`--praxis-workspace-height\`);
    if(region){
      // Keep region marker + position:relative so the absolute handle stays on the boundary.
      region.dataset.praxisWorkspaceRegion=\`\`;
      region.style.position=\`relative\`;
      region.style.removeProperty(\`height\`);
      region.style.removeProperty(\`max-height\`);
      region.style.removeProperty(\`overflow\`);
      for(const node of upperNodes(host,region)){
        delete node.dataset.praxisWorkspaceUpper;
        node.style.removeProperty(\`max-height\`);
        node.style.removeProperty(\`height\`);
        node.style.removeProperty(\`overflow\`);
        node.style.removeProperty(\`overflow-y\`);
        node.style.removeProperty(\`margin-bottom\`);
      }
    }
    try{localStorage.removeItem(KEY);localStorage.removeItem(PREV_KEY)}catch(_e){}
  }
  function applySplit(host,upperPx){
    const region=regionOf(host);
    if(!region)return null;
    const uppers=upperNodes(host,region);
    if(uppers.length===0)return null;
    const hostH=host.clientHeight;
    if(hostH<MIN_WORKSPACE+MIN_UPPER+GRID_CHROME)return null;
    const naturalUpper=naturalUpperHeight(host,region);
    if(naturalUpper<=0)return null;
    const minUpper=Math.min(MIN_UPPER,naturalUpper);
    const availableMax=Math.max(minUpper,hostH-MIN_WORKSPACE-GRID_CHROME);
    const maxUpper=Math.max(minUpper,Math.min(availableMax,naturalUpper));
    const upper=Math.round(Math.min(maxUpper,Math.max(minUpper,upperPx)));
    const workspace=Math.max(MIN_WORKSPACE,hostH-upper-GRID_CHROME);
    const upperVal=\`\${upper}px\`;
    const workspaceVal=\`\${workspace}px\`;
    if(host.dataset.praxisWorkspaceSplit===\`\`&&host.style.getPropertyValue(\`--praxis-upper-height\`)===upperVal&&host.style.getPropertyValue(\`--praxis-workspace-height\`)===workspaceVal&&uppers.every(node=>node.dataset.praxisWorkspaceUpper===\`\`)){
      return {upper,workspace,naturalUpper};
    }
    if(host.scrollTop!==0)host.scrollTop=0;
    host.dataset.praxisWorkspaceSplit=\`\`;
    region.dataset.praxisWorkspaceRegion=\`\`;
    region.style.position=\`relative\`;
    host.style.setProperty(\`--praxis-upper-height\`,upperVal);
    host.style.setProperty(\`--praxis-workspace-height\`,workspaceVal);
    for(const node of uppers){
      node.dataset.praxisWorkspaceUpper=\`\`;
      node.style.height=\`100%\`;
      node.style.maxHeight=\`100%\`;
      node.style.marginBottom=\`0\`;
      node.style.overflowY=\`auto\`;
    }
    return {upper,workspace,naturalUpper};
  }
  function persist(split){
    if(!split)return;
    try{
      localStorage.setItem(KEY,JSON.stringify({upper:split.upper,workspace:split.workspace}));
      localStorage.removeItem(PREV_KEY);
    }catch(_e){}
  }
  function pointerUpper(host,clientY){
    return clientY-host.getBoundingClientRect().top-TOP_GAP-MID_GAP;
  }
  function readSavedUpper(){
    try{
      const raw=localStorage.getItem(KEY);
      if(raw){
        const parsed=JSON.parse(raw);
        const upper=Number(parsed?.upper);
        if(Number.isFinite(upper)&&upper>0)return {upper,migrated:false};
      }
      const prev=localStorage.getItem(PREV_KEY);
      if(prev){
        const parsed=JSON.parse(prev);
        const upper=Number(parsed?.upper);
        if(Number.isFinite(upper)&&upper>0)return {upper,migrated:true};
        localStorage.removeItem(PREV_KEY);
      }
    }catch(_e){}
    return null;
  }
  function ensureHandle(region){
    region.dataset.praxisWorkspaceRegion=\`\`;
    region.style.position=\`relative\`;
    let handle=region.querySelector(\`:scope > [data-praxis-workspace-resize-handle]\`);
    if(handle)return handle;
    handle=document.createElement(\`div\`);
    handle.dataset.praxisWorkspaceResizeHandle=\`\`;
    handle.setAttribute(\`role\`,\`separator\`);
    handle.setAttribute(\`aria-orientation\`,\`horizontal\`);
    handle.setAttribute(\`aria-label\`,\`调整会话区高度\`);
    handle.tabIndex=0;
    region.prepend(handle);
    return handle;
  }
  function bind(host){
    if(installed.has(host))return;
    const region=regionOf(host);
    if(!region)return;
    installed.add(host);
    const handle=ensureHandle(region);
    let pendingRestore=false;
    let pendingMigrated=false;
    let syncQueued=false;
    const syncSplit=()=>{
      syncQueued=false;
      if(!host.isConnected)return;
      const desired=desiredUpperByHost.get(host);
      if(desired===undefined)return;
      if(!host.hasAttribute(\`data-praxis-workspace-split\`)&&!pendingRestore)return;
      const split=applySplit(host,desired);
      if(split){
        pendingRestore=false;
        if(pendingMigrated){
          pendingMigrated=false;
          persist(split);
        }
      }
    };
    const scheduleSync=()=>{
      if(syncQueued||!desiredUpperByHost.has(host))return;
      syncQueued=true;
      requestAnimationFrame(syncSplit);
    };
    const restore=()=>{
      const saved=readSavedUpper();
      if(!saved)return;
      desiredUpperByHost.set(host,saved.upper);
      pendingRestore=true;
      pendingMigrated=saved.migrated;
      if(host.clientHeight<MIN_WORKSPACE+MIN_UPPER+GRID_CHROME){
        requestAnimationFrame(()=>restore());
        return;
      }
      const split=applySplit(host,saved.upper);
      if(split){
        pendingRestore=false;
        if(saved.migrated){
          pendingMigrated=false;
          persist(split);
        }
        expandSessionRows(host);
      }
    };
    restore();
    const contentObserver=new MutationObserver(records=>{
      if(!desiredUpperByHost.has(host))return;
      const currentRegion=regionOf(host);
      for(const rec of records){
        if(currentRegion&&currentRegion.contains(rec.target))continue;
        scheduleSync();
        return;
      }
    });
    contentObserver.observe(host,{childList:true,subtree:true});
    if(typeof ResizeObserver!==\`undefined\`){
      const resizeObserver=new ResizeObserver(()=>scheduleSync());
      resizeObserver.observe(host);
    }
    let drag=null;
    const onMove=event=>{
      if(!drag)return;
      event.preventDefault();
      if(Math.abs(event.clientY-drag.startY)>=1)drag.moved=true;
      const targetUpper=pointerUpper(host,event.clientY)+drag.offset;
      const currentRegion=regionOf(host);
      if(!drag.wasSplit&&!host.hasAttribute(\`data-praxis-workspace-split\`)&&currentRegion){
        const naturalUpper=naturalUpperHeight(host,currentRegion);
        if(naturalUpper>0&&targetUpper>=naturalUpper)return;
      }
      applySplit(host,targetUpper);
    };
    const onUp=()=>{
      if(!drag)return;
      handle.removeAttribute(\`data-active\`);
      document.removeEventListener(\`pointermove\`,onMove);
      document.removeEventListener(\`pointerup\`,onUp);
      document.removeEventListener(\`pointercancel\`,onUp);
      const hadSplit=host.hasAttribute(\`data-praxis-workspace-split\`);
      drag=null;
      if(!hadSplit)return;
      const upper=Number.parseFloat(host.style.getPropertyValue(\`--praxis-upper-height\`))||MIN_UPPER;
      const split=applySplit(host,upper);
      if(split){
        desiredUpperByHost.set(host,split.upper);
        persist(split);
      }
      expandSessionRows(host);
    };
    handle.addEventListener(\`pointerdown\`,event=>{
      if(event.button!==0)return;
      const currentRegion=regionOf(host);
      if(!currentRegion)return;
      event.preventDefault();
      event.stopPropagation();
      const wasSplit=host.hasAttribute(\`data-praxis-workspace-split\`);
      const naturalUpper=naturalUpperHeight(host,currentRegion);
      const currentUpper=wasSplit
        ?(Number.parseFloat(host.style.getPropertyValue(\`--praxis-upper-height\`))||naturalUpper)
        :Math.max(0,naturalUpper-host.scrollTop);
      drag={
        startY:event.clientY,
        offset:currentUpper-pointerUpper(host,event.clientY),
        wasSplit,
        moved:false,
      };
      handle.setAttribute(\`data-active\`,\`\`);
      try{handle.setPointerCapture(event.pointerId)}catch(_e){}
      document.addEventListener(\`pointermove\`,onMove,{passive:false});
      document.addEventListener(\`pointerup\`,onUp);
      document.addEventListener(\`pointercancel\`,onUp);
    });
    handle.addEventListener(\`dblclick\`,event=>{
      event.preventDefault();
      clearSplit(host);
    });
    handle.addEventListener(\`keydown\`,event=>{
      if(event.key!==\`ArrowUp\`&&event.key!==\`ArrowDown\`&&event.key!==\`Home\`)return;
      event.preventDefault();
      if(event.key===\`Home\`){clearSplit(host);return}
      const currentRegion=regionOf(host);
      if(!currentRegion)return;
      const wasSplit=host.hasAttribute(\`data-praxis-workspace-split\`);
      const naturalUpper=naturalUpperHeight(host,currentRegion);
      if(naturalUpper<=0)return;
      const current=wasSplit
        ?(Number.parseFloat(host.style.getPropertyValue(\`--praxis-upper-height\`))||naturalUpper)
        :naturalUpper;
      const step=event.shiftKey?48:16;
      const nextTarget=current+(event.key===\`ArrowUp\`?-step:step);
      if(!wasSplit&&nextTarget>=naturalUpper)return;
      const split=applySplit(host,nextTarget);
      if(split){
        desiredUpperByHost.set(host,split.upper);
        persist(split);
      }
      if(event.key===\`ArrowUp\`)expandSessionRows(host);
    });
  }
  function scan(){
    for(const host of document.querySelectorAll(\`[data-sidebar-scrollport]\`)){
      bind(host);
    }
  }
  scan();
  const observer=new MutationObserver(()=>scan());
  observer.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:[\`data-sidebar-scrollport\`]});
  window.addEventListener(\`resize\`,()=>{
    for(const host of document.querySelectorAll(\`[data-sidebar-scrollport]\`)){
      if(!host.hasAttribute(\`data-praxis-workspace-split\`))continue;
      const desired=desiredUpperByHost.get(host);
      const upper=desired!==undefined?desired:Number.parseFloat(host.style.getPropertyValue(\`--praxis-upper-height\`));
      if(Number.isFinite(upper))applySplit(host,upper);
    }
  });
})();
`

const EXPORTS = 'exports.apply=apply;exports.inject=inject;return module.exports}});'
const PRIOR_CSS_RE = /\/\* praxis-workspace-session-resize(?::v\d+)? \*\/\.bhn1Oq_root:not\(\.bhn1Oq_rail\)\{[^]*?(?=\.bhn1Oq_root:not\(\.bhn1Oq_rail\):has\()/g
const PRIOR_BOOT_RE = /\/\* praxis-workspace-session-resize-boot(?::v\d+)? \*\/\s*\(function praxisWorkspaceSessionResize\(\)\{[\s\S]*?\}\)\(\);\n?/g

function stripPriorWorkspaceSessionResize(source) {
  let next = source.replace(PRIOR_BOOT_RE, '')
  next = next.replace(PRIOR_CSS_RE, ROOT_RULE)
  return next
}

export function patchWorkspaceSessionResizeSource(source) {
  if (source.includes(MARKER) && source.includes(BOOT_MARKER)) {
    return { source, changed: false, already: true }
  }
  let base = stripPriorWorkspaceSessionResize(source)
  if (!base.includes(ROOT_RULE)) {
    throw new Error('workspace session region CSS rule missing; refuse to leave height fixed without a known seam')
  }
  if (!base.includes('data-sidebar-workspace-header') || !base.includes('data-sidebar-list-area')) {
    throw new Error('workspace session region markers missing; refuse to attach resize handle')
  }
  if (!base.includes(EXPORTS)) {
    throw new Error('workspace client export trailer missing; refuse to inject resize boot')
  }
  let next = base.replace(ROOT_RULE, ROOT_RULE_PATCHED)
  next = next.replace(EXPORTS, `${BOOT}${EXPORTS}`)
  if (!next.includes(MARKER) || !next.includes(BOOT_MARKER) || !next.includes('--praxis-upper-height') || !next.includes('--praxis-workspace-height') || !next.includes('调整会话区高度') || !next.includes('data-sidebar-scrollport')) {
    throw new Error('workspace-session-resize patch did not apply')
  }
  return { source: next, changed: true, already: false }
}

function collectTargets(root) {
  const targets = new Set()
  targets.add(resolveProfilePackageFile(root, PACKAGE_NAME, 'lib/client.js'))
  for (const match of globSync(`**/node_modules/${PACKAGE_NAME}/lib/client.js`, {
    cwd: resolve(root),
    absolute: true,
    nodir: true,
  })) {
    if (existsSync(match)) targets.add(realpathSync(match))
  }
  return [...targets]
}

export function patchWorkspaceSessionResizeAt(profile) {
  const results = []
  for (const path of collectTargets(profile)) {
    const patched = patchWorkspaceSessionResizeSource(readFileSync(path, 'utf8'))
    if (patched.changed) writeFileSync(path, patched.source)
    results.push({ file: path, ...patched })
  }
  return results
}

const invoked = process.argv[1]?.endsWith('patch-workspace-session-resize.mjs')
if (invoked && process.argv.includes('--self-test')) {
  const sample = `const css$2=\`${ROOT_RULE}.bhn1Oq_root:not(.bhn1Oq_rail):has(.bhn1Oq_searchExpanded){height:100cqh}\`;("data-sidebar-workspace-header":\`\`,children:[]);("data-sidebar-list-area":\`\`,children:[]);${EXPORTS}`
  const once = patchWorkspaceSessionResizeSource(sample)
  if (!once.changed || !once.source.includes(MARKER) || !once.source.includes(BOOT_MARKER) || !once.source.includes('--praxis-upper-height') || !once.source.includes('--praxis-workspace-height') || !once.source.includes('[data-sidebar-scrollport]')) {
    throw new Error('self-test did not enable workspace session resize')
  }
  const twice = patchWorkspaceSessionResizeSource(once.source)
  if (!twice.already || twice.source !== once.source) throw new Error('self-test was not idempotent')
  const prior = sample
    .replace(ROOT_RULE, `/* praxis-workspace-session-resize:v11 */${ROOT_RULE}[data-sidebar-scrollport][data-praxis-workspace-split]{overflow:hidden!important}[data-praxis-workspace-resize-handle]{position:absolute;top:0;left:0;right:0;height:12px}`)
    .replace(EXPORTS, `/* praxis-workspace-session-resize-boot:v11 */\n(function praxisWorkspaceSessionResize(){const KEY=\`praxis.sidebar.workspaceSplit.v11\`;})();\n${EXPORTS}`)
  const migrated = patchWorkspaceSessionResizeSource(prior)
  if (!migrated.changed || !migrated.source.includes(MARKER) || !migrated.source.includes(BOOT_MARKER) || migrated.source.includes('/* praxis-workspace-session-resize:v11 */') || migrated.source.includes('/* praxis-workspace-session-resize-boot:v11 */') || !migrated.source.includes('naturalUpperHeight')) {
    throw new Error('self-test did not migrate prior workspace session resize')
  }
  let missing = false
  try { patchWorkspaceSessionResizeSource('no workspace css') } catch { missing = true }
  if (!missing) throw new Error('self-test accepted an unknown workspace bundle')
  console.log('workspace-session-resize patch self-test ok')
} else if (invoked && process.argv[2] && !process.argv[2].startsWith('--')) {
  patchWorkspaceSessionResizeAt(process.argv[2])
}
