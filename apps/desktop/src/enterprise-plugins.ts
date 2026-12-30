/** Enterprise delivery prefers the bundled 企业连接 Profile; never copies account data. */
import {createHash} from 'node:crypto';
import {copyFileSync,cpSync,existsSync,mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {dump,load} from 'js-yaml';
const execute=promisify(execFile);
export const enterprisePluginNames=['workdsh-provider-identity-enterprise','workdsh-plugin-enterprise-collaboration'] as const;
export const enterpriseArchivePrefix='file:./enterprise-plugin-archives/';
type ProfileManifest={dependencies?:Record<string,string>,optionalDependencies?:Record<string,string>};
type PackageManifest={name?:string,version?:string,dependencies?:Record<string,string>,exports?:Record<string,unknown>,peerDependencies?:Record<string,string>};
function connectionSpec(manifest:ProfileManifest):string|undefined{
 return manifest.dependencies?.['workdsh-enterprise-connection']
  ?? manifest.optionalDependencies?.['workdsh-enterprise-connection'];
}
const PLUGIN_INSTALL_ENV_KEYS=[
 'SystemRoot','SystemDrive','WINDIR','ComSpec','PATHEXT','PATH','USERPROFILE','HOME','APPDATA','LOCALAPPDATA',
 'TEMP','TMP','TMPDIR','LANG','LC_ALL','HTTP_PROXY','HTTPS_PROXY','NO_PROXY','http_proxy','https_proxy','no_proxy',
 'npm_config_registry','npm_config_store_dir','NPM_CONFIG_REGISTRY',
] as const;
/** Keep pnpm/node free of Electron shell variables such as NODE_OPTIONS / ELECTRON_*. */
export function pluginInstallEnv(nodeExecutable:string,base:NodeJS.ProcessEnv=process.env):NodeJS.ProcessEnv{
 // CI=true keeps pnpm non-interactive, but also defaults frozen-lockfile. Enterprise
 // compose rewrites package.json with local archive specs, so installs must be allowed
 // to refresh the member lockfile without hitting the registry.
 const env:NodeJS.ProcessEnv={CI:'true',npm_config_frozen_lockfile:'false'};
 for(const key of PLUGIN_INSTALL_ENV_KEYS){
  if(base[key])env[key]=base[key];
 }
 const nodeDir=dirname(nodeExecutable);
 env.PATH=env.PATH?`${nodeDir}${process.platform==='win32'?';':':'}${env.PATH}`:nodeDir;
 return env;
}
function commandOutput(error:unknown):string{
 if(!error||typeof error!=='object')return '';
 const row=error as {stdout?:Buffer|string,stderr?:Buffer|string,code?:number|string|null,signal?:string|null};
 const chunks=[row.stderr,row.stdout].map(part=>String(part||'').trim()).filter(Boolean);
 const detail=chunks.join('\n').trim();
 const status=row.code!=null?`exit ${row.code}`:row.signal?`signal ${row.signal}`:'';
 return [status,detail].filter(Boolean).join('\n').trim();
}
type PackageManagerRun={env?:NodeJS.ProcessEnv,logDirectory?:string};
async function runPluginPackageManager(node:string,pnpmArgs:string[],cwd:string,options:PackageManagerRun={}):Promise<string>{
 const env=pluginInstallEnv(node,options.env??process.env);
 try{
  const result=await execute(node,pnpmArgs,{cwd,timeout:240000,env,windowsHide:true,encoding:'utf8',maxBuffer:16*1024*1024});
  return String(result.stdout||'');
 }catch(error){
  const detail=commandOutput(error);
  const message=error instanceof Error?error.message:String(error);
  let failure=detail?`企业插件安装失败：${detail.slice(-2000)}`:message;
  if(options.logDirectory){
   try{
    mkdirSync(options.logDirectory,{recursive:true});
    const path=join(options.logDirectory,'enterprise-plugin-install-failure.log');
    writeFileSync(path,`${new Date().toISOString()}\ncwd=${cwd}\nnode=${node}\nargs=${JSON.stringify(pnpmArgs)}\n\n${failure}\n`,{mode:0o600});
    failure+=`\n\n错误记录：${path}`;
   }catch{/* Keep the install cause even if the local record cannot be written. */}
  }
  throw new Error(failure);
 }
}
/** Resolve a production dependency that pnpm may have hoisted above the plugin directory. */
export function resolveInstalledPackage(startDir:string,name:string):string|undefined{
 let current=startDir;
 for(let hop=0;hop<12;hop++){
  const candidate=join(current,'node_modules',...name.split('/'));
  if(existsSync(join(candidate,'package.json')))return candidate;
  const parent=dirname(current);
  if(parent===current)break;
  current=parent;
 }
 return undefined;
}
/** Match npm/pnpm pack archive naming, including scoped packages. */
export function packedArchiveName(name:string,version:string):string{
 return `${name.replace(/^@/u,'').replace(/\//gu,'-')}-${version}.tgz`;
}
/**
 * Pack from a writable staging copy. Windows cannot reliably `pnpm pack` with cwd
 * under Program Files; the tarball must land in the enterprise Home archives dir.
 */
async function packIntoArchives(node:string,pnpm:string,directory:string,archives:string,options:PackageManagerRun={}):Promise<string>{
 const pkg=JSON.parse(readFileSync(join(directory,'package.json'),'utf8')) as PackageManifest;
 if(typeof pkg.name!=='string'||typeof pkg.version!=='string')throw Error(`企业插件清单无效：${directory}`);
 const expected=packedArchiveName(pkg.name,pkg.version);
 const destination=join(archives,expected);
 const stageRoot=join(archives,'.stage');
 mkdirSync(stageRoot,{recursive:true,mode:0o700});
 const stage=join(stageRoot,createHash('sha256').update(directory).digest('hex').slice(0,16));
 rmSync(stage,{recursive:true,force:true});
 mkdirSync(dirname(stage),{recursive:true,mode:0o700});
 cpSync(directory,stage,{
  recursive:true,
  dereference:true,
  filter:(source)=>{
   if(source===directory)return true;
   const relative=source.slice(directory.length);
   return !relative.split(/[/\\]/u).includes('node_modules');
  },
 });
 try{
  await runPluginPackageManager(node,[pnpm,'pack','--pack-destination',archives],stage,options);
  if(existsSync(destination))return expected;
  const beside=join(stage,expected);
  if(existsSync(beside)){
   copyFileSync(beside,destination);
   return expected;
  }
  const found=readdirSync(archives).filter(name=>/\.tgz$/u.test(name));
  throw Error(`企业插件导出失败：${pkg.name}@${pkg.version} → ${found.join(',')||'无产物'}`);
  }finally{
  rmSync(stage,{recursive:true,force:true});
 }
}
function readCompatibleEnterprisePlugin(path:string,name:string,version:string):void{
 if(!existsSync(path))throw Error('企业插件尚未完成安装：'+name);
 const pkg=JSON.parse(readFileSync(path,'utf8')) as PackageManifest;
 if(pkg.name!==name||!pkg.exports?.['./desktop']||pkg.peerDependencies?.['@deepseek-ai/dsh']!==version){
  throw Error('企业插件与当前 DSH 不兼容：'+name);
 }
}

export function installedEnterprisePlugins(profile:string,version:string):string[]{
 if(!existsSync(join(profile,'package.json')))return [];
 const manifest=JSON.parse(readFileSync(join(profile,'package.json'),'utf8')) as ProfileManifest;
 const bundle=connectionSpec(manifest);
 const bundleRoot=join(profile,'node_modules','workdsh-enterprise-connection');
 if(bundle&&!existsSync(join(bundleRoot,'package.json')))throw Error('企业连接包尚未完成安装');
 const names:string[]=[];
 for(const name of enterprisePluginNames){
  if(!bundle&&![manifest.dependencies,manifest.optionalDependencies].some(section=>section?.[name]))continue;
  // Nested media under 企业连接 is the pack source; Host may still load a prior
  // top-level compose from enterprise-plugin-archives. Require both when present.
  const nested=join(bundle?bundleRoot:profile,'node_modules',name,'package.json');
  readCompatibleEnterprisePlugin(nested,name,version);
  const composed=manifest.dependencies?.[name]??manifest.optionalDependencies?.[name];
  if(typeof composed==='string'&&composed.includes('enterprise-plugin-archives')){
   readCompatibleEnterprisePlugin(join(profile,'node_modules',name,'package.json'),name,version);
  }
  names.push(name);
 }
 return names;
}

/** True only when Host can resolve every enterprise profile bundle from the Profile root. */
export function enterprisePluginsHostReady(profile:string,version:string):boolean{
 try{
  if(!enterprisePluginNames.every(name=>installedEnterprisePlugins(profile,version).includes(name)))return false;
  for(const name of enterprisePluginNames){
   readCompatibleEnterprisePlugin(join(profile,'node_modules',name,'package.json'),name,version);
  }
  return true;
 }catch{
  return false;
 }
}
/**
 * Prefer a ready personal Profile, then the immutable bundled installer Profile.
 * Incomplete personal materialization must not hide a complete bundled 企业连接.
 */
export function resolveEnterprisePluginSource(personalProfile:string,bundledProfile:string,version:string):string|undefined{
 for(const profile of [personalProfile,bundledProfile]){
  try{
   const names=installedEnterprisePlugins(profile,version);
   if(names.includes(enterprisePluginNames[0])){
    // Ensure the candidate actually carries the full transitive dependency closure
    // (e.g. @deepseek-ai/schemastery); stale personal Homes from older builds may not.
    collectEnterprisePluginPackages(profile,names);
    return profile;
   }
  }catch{
   // Try the next candidate; half-installed personal Homes are common before first plugin sync.
  }
 }
 return undefined;
}
/** Collect enterprise plugins and their full transitive production dependency closure via BFS. */
export function collectEnterprisePluginPackages(source:string,names:readonly string[]):Map<string,string>{
 const sourceManifest=JSON.parse(readFileSync(join(source,'package.json'),'utf8')) as ProfileManifest;
 const connectionRoot=connectionSpec(sourceManifest)?join(source,'node_modules','workdsh-enterprise-connection'):source;
 const toPack=new Map<string,string>();
 const queue:Array<{name:string,directory:string}>=[];
 for(const name of names){
  const directory=join(connectionRoot,'node_modules',name);
  if(!existsSync(join(directory,'package.json')))throw Error(`企业插件尚未完成安装：${name}`);
  if(!toPack.has(name)){toPack.set(name,directory);queue.push({name,directory});}
 }
 // Offline customer networks cannot fetch transitive production deps such as
 // @deepseek-ai/schemastery -> @standard-schema/spec / @deepseek-ai/cosmokit.
 for(let index=0;index<queue.length;index++){
  const current=queue[index]!;
  const pkg=JSON.parse(readFileSync(join(current.directory,'package.json'),'utf8')) as PackageManifest;
  for(const depName of Object.keys(pkg.dependencies??{})){
   if(toPack.has(depName))continue;
   const depDirectory=resolveInstalledPackage(current.directory,depName);
   if(!depDirectory)throw Error(`企业插件缺少运行依赖：${depName}（${current.name}）`);
   toPack.set(depName,depDirectory);
   queue.push({name:depName,directory:depDirectory});
  }
 }
 return toPack;
}

export async function composeInstalledEnterprisePlugins(
 source:string,target:string,version:string,node:string,pnpm:string,
 options:PackageManagerRun={},
):Promise<string[]>{
 const names=installedEnterprisePlugins(source,version);
 if(!names.includes(enterprisePluginNames[0]))throw Error('安装包缺少可用的企业连接组件，请使用含企业连接的完整安装包');
 // Nested plugins under 企业连接 are pack media only. DSH resolves profile bundles from
 // the Profile root, so Host readiness requires top-level node_modules installs.
 if(enterprisePluginsHostReady(target,version))return [...enterprisePluginNames];
 const run=options;
 const manifestFile=join(target,'package.json');const manifest=JSON.parse(readFileSync(manifestFile,'utf8'));
 const archives=join(target,'enterprise-plugin-archives');mkdirSync(archives,{recursive:true,mode:0o700});
 manifest.dependencies??={};
 // Always collect the full closure from source (ignoring partial target archive entries
 // left by an earlier failed compose) and pack in parallel without copying credentials.
 const toPack=collectEnterprisePluginPackages(source,names);
 const packed=await Promise.all([...toPack.entries()].map(async([pkgName,directory])=>[pkgName,await packIntoArchives(node,pnpm,directory,archives,run)] as const));
 for(const [pkgName,filename] of packed)manifest.dependencies[pkgName]=enterpriseArchivePrefix+filename;
 for(const name of enterprisePluginNames)if(!names.includes(name)){delete manifest.dependencies[name];delete manifest.optionalDependencies?.[name];}
 writeFileSync(manifestFile,JSON.stringify(manifest,null,2)+'\n',{mode:0o600});
 // Profile pnpm-workspace overrides pin registry versions (e.g. schemastery@3.18.5, cosmokit@1.8.6).
 // Those pins beat package.json file: archives under --offline and force registry metadata.
 pinEnterpriseArchiveOverrides(target,manifest.dependencies??{});
 // Match personal-home installs: Desktop has no TTY, and the Profile packageManager
 // pin must not make bundled pnpm fetch/run another engine before this install.
 // Prefer local archives only; customer sites often block the public registry.
 // --no-frozen-lockfile is required: CI=true would otherwise reject the rewritten
 // package.json (e.g. newly packed @deepseek-ai/schemastery and transitive deps) before offline install.
 await runPluginPackageManager(node,[pnpm,'--dir',target,'--pm-on-fail=ignore','--config.verify-deps-before-run=false','--config.confirmModulesPurge=false','install','--prod','--force','--ignore-scripts','--offline','--no-frozen-lockfile'],target,run);
 return names;
}

/** Point workspace overrides at packed archives so offline compose does not hit the registry. */
export function pinEnterpriseArchiveOverrides(profile:string,dependencies:Record<string,string>):boolean{
 const workspaceFile=join(profile,'pnpm-workspace.yaml');
 if(!existsSync(workspaceFile))return false;
 const archivePins=Object.fromEntries(Object.entries(dependencies).filter(([,spec])=>spec.startsWith(enterpriseArchivePrefix)));
 if(!Object.keys(archivePins).length)return false;
 const parsed=load(readFileSync(workspaceFile,'utf8'));
 if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error('Profile 包管理配置必须是 YAML 对象');
 const workspace=parsed as {overrides?:Record<string,unknown>};
 const overrides={...(workspace.overrides&&typeof workspace.overrides==='object'&&!Array.isArray(workspace.overrides)?workspace.overrides:{}),...archivePins};
 if(JSON.stringify(workspace.overrides??{})===JSON.stringify(overrides))return false;
 workspace.overrides=overrides;
 writeFileSync(workspaceFile,dump(workspace),{mode:0o600});
 return true;
}
