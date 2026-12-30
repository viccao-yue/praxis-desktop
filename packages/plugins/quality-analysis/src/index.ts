import type { Context } from '@deepseek-ai/cordis';
import type { WorkbenchDescriptor, LibraryService } from 'workdsh-contracts';
import { mountQualityRecordsHost } from './runtime/records-host.js';
import { QualityArtifactExecutor } from './runtime/artifact-executor.js';
import { QualityAnalysisExecutor } from './runtime/analysis-executor.js';
import { QualityCsvImporter } from './runtime/csv-import.js';
import { QualityXlsxImporter } from './runtime/xlsx-import.js';
interface UnifiedAssetServiceLike {
  list(space: 'my' | 'team', parentId?: string): unknown[];
  uploadFile(actor: { principalId: string; organizationId: string }, space: 'my' | 'team', input: { name: string; bytes: Uint8Array; parentId?: string; mediaType?: string }): Promise<unknown>;
  readOriginalBytes(space: 'my' | 'team', assetId: string): Promise<{ node: unknown; bytes: Uint8Array }>;
  saveOriginalRevision(space: 'my' | 'team', input: { assetId: string; expectedRevisionId: string; bytes: Uint8Array }): Promise<unknown>;
}

export function adaptAssetsToLibraryService(assetsService: UnifiedAssetServiceLike): LibraryService {
  const resolveSpace = (assetId: string): 'my' | 'team' => {
    const myList = assetsService.list('my') as Array<{ id?: string; assetId?: string }>;
    return myList.some((entry) => entry.id === assetId || entry.assetId === assetId) ? 'my' : 'team';
  };
  return {
    list: async (_actor: unknown, parentId?: string) => assetsService.list('my', parentId) as any,
    importAsset: async (actor: { principalId: string; organizationId: string }, input: { name: string; bytes: Uint8Array; parentId?: string; mediaType?: string }) => assetsService.uploadFile(actor, 'my', {
      name: input.name,
      bytes: input.bytes,
      parentId: input.parentId,
      mediaType: input.mediaType,
    }) as any,
    readOriginal: async (_actor: unknown, assetId: string) => {
      try {
        return (await assetsService.readOriginalBytes('my', assetId)).bytes;
      } catch {
        return (await assetsService.readOriginalBytes(resolveSpace(assetId), assetId)).bytes;
      }
    },
    saveOriginalRevision: async (_actor: unknown, input: { assetId: string; expectedRevisionId: string; bytes: Uint8Array }) => assetsService.saveOriginalRevision('my', {
      assetId: input.assetId,
      expectedRevisionId: input.expectedRevisionId,
      bytes: input.bytes,
    }) as any,
  } as unknown as LibraryService;
}

export const name = 'workdsh-quality-analysis';
export const inject = ['storageDomain','workdshIdentity','connection','workdshWorkbenchRegistration','workdshAssets','tools','agents','workdshAccess','sessionController','workspaceController','workspaceRegistry'];
export const descriptor: WorkbenchDescriptor = {id:'workdsh.quality-analysis',title:'质量分析',description:'检验数据、缺陷分析和可追溯报告',protocolVersion:'1.0',layout:'full-page',hostCompatibility:{sdk:'^1.0.0',harness:'0.2.2-rc.5'},capabilities:[]};
export async function apply(ctx:Context) {
 const artifacts = new QualityArtifactExecutor(new URL('./artifact-worker.js',import.meta.url));
 const analysis = new QualityAnalysisExecutor(new URL('./analysis-worker.js',import.meta.url));
 const csv = new QualityCsvImporter(new URL('./csv-worker.js',import.meta.url));
 const xlsx = new QualityXlsxImporter(new URL('./xlsx-worker.js',import.meta.url));
 ctx.effect(()=>()=>Promise.allSettled([artifacts.close(),analysis.close(),csv.close(),xlsx.close()]),'workdsh.quality.workers.close');
 const assets = ctx.get('workdshAssets') as { service?: UnifiedAssetServiceLike } | undefined;
 const library = (ctx.get('workdshLibrary') as LibraryService | undefined) ?? (assets?.service ? adaptAssetsToLibraryService(assets.service) : undefined);
 mountQualityRecordsHost(ctx,artifacts,analysis,library ? {library,csv,xlsx} : undefined);
 const registration = ctx.get('workdshWorkbenchRegistration') as {registerManaged(caller:Context,declaration:WorkbenchDescriptor,page:string):Promise<unknown>};
 await registration.registerManaged(ctx,descriptor,'workdsh-quality-analysis-page');
}
