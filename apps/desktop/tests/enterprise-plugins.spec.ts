import {it,expect} from 'vitest';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';import {tmpdir} from 'node:os';
import {collectEnterprisePluginPackages,enterprisePluginsHostReady,installedEnterprisePlugins,packedArchiveName,pinEnterpriseArchiveOverrides,pluginInstallEnv,resolveEnterprisePluginSource,resolveInstalledPackage} from '../src/enterprise-plugins.ts';
import {load} from 'js-yaml';

function writeConnectionProfile(root:string,version='0.2.0-rc.2'){
 writeFileSync(join(root,'package.json'),JSON.stringify({optionalDependencies:{'workdsh-enterprise-connection':'file:./enterprise.tgz'}}));
 const bundle=join(root,'node_modules','workdsh-enterprise-connection');mkdirSync(bundle,{recursive:true});writeFileSync(join(bundle,'package.json'),'{}');
 for(const name of ['workdsh-provider-identity-enterprise','workdsh-plugin-enterprise-collaboration']){
  const directory=join(bundle,'node_modules',name);mkdirSync(directory,{recursive:true});
  writeFileSync(join(directory,'package.json'),JSON.stringify({name,exports:{'./desktop':'./dist/desktop.js'},peerDependencies:{'@deepseek-ai/dsh':version}}));
 }
}

it('keeps enterprise plugin installs free of Electron shell environment variables',()=>{
  const env=pluginInstallEnv('/runtime/node/bin/node',{
    PATH:'/usr/bin',
    SystemRoot:'C:\\Windows',
    SystemDrive:'C:',
    HTTPS_PROXY:'http://proxy.example:8080',
    npm_config_registry:'https://registry.npmmirror.com',
    NODE_OPTIONS:'--require=electron-hack',
    ELECTRON_RUN_AS_NODE:'1',
    CI:'false',
    SECRET_TOKEN:'nope',
  });
  expect(env.CI).toBe('true');
  expect(env.npm_config_frozen_lockfile).toBe('false');
  expect(env.NODE_OPTIONS).toBeUndefined();
  expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
  expect(env.SECRET_TOKEN).toBeUndefined();
  expect(env.PATH?.startsWith('/runtime/node/bin')).toBe(true);
  expect(env.SystemRoot).toBe('C:\\Windows');
  expect(env.SystemDrive).toBe('C:');
  expect(env.HTTPS_PROXY).toBe('http://proxy.example:8080');
  expect(env.npm_config_registry).toBe('https://registry.npmmirror.com');
});

it('resolves hoisted production dependencies from ancestor node_modules',()=>{
  const root=mkdtempSync(join(tmpdir(),'enterprise-hoist-'));
  try{
    const plugin=join(root,'node_modules','workdsh-plugin-enterprise-collaboration');
    const hoisted=join(root,'node_modules','@deepseek-ai','schemastery');
    mkdirSync(plugin,{recursive:true});
    mkdirSync(hoisted,{recursive:true});
    writeFileSync(join(hoisted,'package.json'),JSON.stringify({name:'@deepseek-ai/schemastery',version:'3.18.5'}));
    expect(resolveInstalledPackage(plugin,'@deepseek-ai/schemastery')).toBe(hoisted);
    expect(resolveInstalledPackage(plugin,'missing-dep')).toBeUndefined();
  }finally{rmSync(root,{recursive:true,force:true});}
});

it('names packed archives the way npm/pnpm pack does for scoped packages',()=>{
  expect(packedArchiveName('workdsh-provider-identity-enterprise','0.1.0-alpha.3'))
    .toBe('workdsh-provider-identity-enterprise-0.1.0-alpha.3.tgz');
  expect(packedArchiveName('@deepseek-ai/schemastery','3.18.5'))
    .toBe('deepseek-ai-schemastery-3.18.5.tgz');
});

it('discovers explicitly installed enterprise code and rejects incompatible versions without granting identity',()=>{
 const root=mkdtempSync(join(tmpdir(),'enterprise-plugins-'));const name='workdsh-provider-identity-enterprise';
 try{
  expect(installedEnterprisePlugins(root,'0.2.0-rc.2')).toEqual([]);
  writeFileSync(join(root,'package.json'),JSON.stringify({dependencies:{[name]:'file:./account.tgz'}}));
  expect(()=>installedEnterprisePlugins(root,'0.2.0-rc.2')).toThrow('尚未完成安装');
  const directory=join(root,'node_modules',name);mkdirSync(directory,{recursive:true});
  writeFileSync(join(directory,'package.json'),JSON.stringify({name,exports:{'./desktop':'./dist/desktop.js'},peerDependencies:{'@deepseek-ai/dsh':'0.2.0-rc.2'}}));
  expect(installedEnterprisePlugins(root,'0.2.0-rc.2')).toEqual([name]);
  expect(()=>installedEnterprisePlugins(root,'different')).toThrow('不兼容');
 }finally{rmSync(root,{recursive:true,force:true});}
});

it('discovers both bundled enterprise plugins only while their connection package remains explicitly installed',()=>{
 const root=mkdtempSync(join(tmpdir(),'enterprise-bundle-'));
 try{
  writeConnectionProfile(root);
  expect(installedEnterprisePlugins(root,'0.2.0-rc.2')).toHaveLength(2);
  writeFileSync(join(root,'package.json'),JSON.stringify({optionalDependencies:{'workdsh-enterprise-connection':'file:./enterprise.tgz'}}));
  expect(installedEnterprisePlugins(root,'0.2.0-rc.2')).toHaveLength(2);
 writeFileSync(join(root,'package.json'),'{}');expect(installedEnterprisePlugins(root,'0.2.0-rc.2')).toEqual([]);
 }finally{rmSync(root,{recursive:true,force:true})}
});

it('pins packed enterprise archives over registry versions in pnpm-workspace overrides',()=>{
 const root=mkdtempSync(join(tmpdir(),'enterprise-override-'));
 try{
  writeFileSync(join(root,'pnpm-workspace.yaml'),'overrides:\n  "@deepseek-ai/schemastery": 3.18.5\n  "@deepseek-ai/dsh": 0.2.2-rc.5\n');
  expect(pinEnterpriseArchiveOverrides(root,{
   '@deepseek-ai/schemastery':'file:./enterprise-plugin-archives/deepseek-ai-schemastery-3.18.5.tgz',
   'workdsh-provider-identity-enterprise':'file:./enterprise-plugin-archives/workdsh-provider-identity-enterprise-0.1.0-alpha.3.tgz',
  })).toBe(true);
  const overrides=(load(readFileSync(join(root,'pnpm-workspace.yaml'),'utf8')) as {overrides:Record<string,string>}).overrides;
  expect(overrides['@deepseek-ai/schemastery']).toBe('file:./enterprise-plugin-archives/deepseek-ai-schemastery-3.18.5.tgz');
  expect(overrides['@deepseek-ai/dsh']).toBe('0.2.2-rc.5');
  expect(overrides['workdsh-provider-identity-enterprise']).toContain('enterprise-plugin-archives');
 }finally{rmSync(root,{recursive:true,force:true})}
});

it('treats nested connection plugins as pack media, not Host-ready top-level installs',()=>{
 const root=mkdtempSync(join(tmpdir(),'enterprise-nested-only-'));
 try{
  writeConnectionProfile(root,'0.2.2-rc.5');
  expect(installedEnterprisePlugins(root,'0.2.2-rc.5')).toHaveLength(2);
  expect(enterprisePluginsHostReady(root,'0.2.2-rc.5')).toBe(false);
  for(const name of ['workdsh-provider-identity-enterprise','workdsh-plugin-enterprise-collaboration']){
   const directory=join(root,'node_modules',name);mkdirSync(directory,{recursive:true});
   writeFileSync(join(directory,'package.json'),JSON.stringify({
    name,exports:{'./desktop':'./dist/desktop.js'},peerDependencies:{'@deepseek-ai/dsh':'0.2.2-rc.5'},
   }));
  }
  expect(enterprisePluginsHostReady(root,'0.2.2-rc.5')).toBe(true);
 }finally{rmSync(root,{recursive:true,force:true})}
});

it('rejects a refreshed connection nest when composed archive plugins still pin an older DSH',()=>{
 const root=mkdtempSync(join(tmpdir(),'enterprise-stale-compose-'));
 try{
  writeConnectionProfile(root,'0.2.2-rc.5');
  const name='workdsh-provider-identity-enterprise';
  const collaboration='workdsh-plugin-enterprise-collaboration';
  writeFileSync(join(root,'package.json'),JSON.stringify({
   dependencies:{
    'workdsh-enterprise-connection':'file:./enterprise.tgz',
    [name]:'file:./enterprise-plugin-archives/identity.tgz',
    [collaboration]:'file:./enterprise-plugin-archives/collaboration.tgz',
   },
  }));
  for(const plugin of [name,collaboration]){
   const directory=join(root,'node_modules',plugin);mkdirSync(directory,{recursive:true});
   writeFileSync(join(directory,'package.json'),JSON.stringify({
    name:plugin,exports:{'./desktop':'./dist/desktop.js'},peerDependencies:{'@deepseek-ai/dsh':'0.2.1-rc.2'},
   }));
  }
  expect(()=>installedEnterprisePlugins(root,'0.2.2-rc.5')).toThrow('不兼容');
 }finally{rmSync(root,{recursive:true,force:true})}
});

it('collects transitive production dependencies recursively and handles cycles',()=>{
 const root=mkdtempSync(join(tmpdir(),'enterprise-transitive-'));
 try{
  writeConnectionProfile(root,'0.2.2-rc.5');
  const collab=join(root,'node_modules','workdsh-enterprise-connection','node_modules','workdsh-plugin-enterprise-collaboration');
  writeFileSync(join(collab,'package.json'),JSON.stringify({
   name:'workdsh-plugin-enterprise-collaboration',exports:{'./desktop':'./dist/desktop.js'},peerDependencies:{'@deepseek-ai/dsh':'0.2.2-rc.5'},
   dependencies:{'@deepseek-ai/schemastery':'3.18.5'},
  }));
  const schemastery=join(root,'node_modules','@deepseek-ai','schemastery');
  const spec=join(root,'node_modules','@standard-schema','spec');
  const cosmokit=join(root,'node_modules','@deepseek-ai','cosmokit');
  for(const dir of [schemastery,spec,cosmokit])mkdirSync(dir,{recursive:true});
  writeFileSync(join(schemastery,'package.json'),JSON.stringify({name:'@deepseek-ai/schemastery',version:'3.18.5',dependencies:{'@standard-schema/spec':'^1.1.0','@deepseek-ai/cosmokit':'~1.8.6'}}));
  // Introduce a back-edge cycle to ensure traversal terminates cleanly.
  writeFileSync(join(spec,'package.json'),JSON.stringify({name:'@standard-schema/spec',version:'1.1.0',dependencies:{'@deepseek-ai/cosmokit':'~1.8.6'}}));
  writeFileSync(join(cosmokit,'package.json'),JSON.stringify({name:'@deepseek-ai/cosmokit',version:'1.8.6',dependencies:{'@deepseek-ai/schemastery':'3.18.5'}}));
  const collected=collectEnterprisePluginPackages(root,['workdsh-provider-identity-enterprise','workdsh-plugin-enterprise-collaboration']);
  expect([...collected.keys()].sort()).toEqual([
   '@deepseek-ai/cosmokit',
   '@deepseek-ai/schemastery',
   '@standard-schema/spec',
   'workdsh-plugin-enterprise-collaboration',
   'workdsh-provider-identity-enterprise',
  ]);
  expect(collected.get('@standard-schema/spec')).toBe(spec);
  expect(collected.get('@deepseek-ai/cosmokit')).toBe(cosmokit);
  rmSync(spec,{recursive:true,force:true});
  expect(()=>collectEnterprisePluginPackages(root,['workdsh-provider-identity-enterprise','workdsh-plugin-enterprise-collaboration'])).toThrow('@standard-schema/spec');
 }finally{rmSync(root,{recursive:true,force:true});}
});

it('falls back to the bundled installer Profile when personal Home declares connection but is not ready',()=>{
 const personal=mkdtempSync(join(tmpdir(),'enterprise-personal-'));
 const bundled=mkdtempSync(join(tmpdir(),'enterprise-bundled-'));
 const empty=mkdtempSync(join(tmpdir(),'enterprise-empty-'));
 try{
  writeFileSync(join(personal,'package.json'),JSON.stringify({optionalDependencies:{'workdsh-enterprise-connection':'file:./enterprise.tgz'}}));
  writeConnectionProfile(bundled);
  expect(resolveEnterprisePluginSource(personal,bundled,'0.2.0-rc.2')).toBe(bundled);
  writeConnectionProfile(personal);
  expect(resolveEnterprisePluginSource(personal,bundled,'0.2.0-rc.2')).toBe(personal);
  expect(resolveEnterprisePluginSource(personal,empty,'0.2.0-rc.2')).toBe(personal);
  // Stale personal Home missing a transitive production dependency must fall back to bundled.
  const personalCollab=join(personal,'node_modules','workdsh-enterprise-connection','node_modules','workdsh-plugin-enterprise-collaboration');
  writeFileSync(join(personalCollab,'package.json'),JSON.stringify({
   name:'workdsh-plugin-enterprise-collaboration',exports:{'./desktop':'./dist/desktop.js'},peerDependencies:{'@deepseek-ai/dsh':'0.2.0-rc.2'},
   dependencies:{'@deepseek-ai/schemastery':'3.18.5'},
  }));
  expect(resolveEnterprisePluginSource(personal,bundled,'0.2.0-rc.2')).toBe(bundled);
 }finally{
  rmSync(personal,{recursive:true,force:true});
  rmSync(bundled,{recursive:true,force:true});
  rmSync(empty,{recursive:true,force:true});
 }
});
