import COS from 'cos-nodejs-sdk-v5';
import pool from './db';

const REPORT_IMAGES_PREFIX = 'report-images/';
const COS_REQUEST_TIMEOUT_MS = 30_000;
const COS_DELETE_BATCH_SIZE = 1000;
export const MAX_ORPHAN_PREVIEW = 500;

export type GcPhase = 'idle' | 'scanning_db' | 'listing_cos' | 'deleting' | 'completed' | 'failed';
export type GcStatus = 'idle' | 'running' | 'completed' | 'failed';

export interface GcResult {
  success: boolean;
  dryRun: boolean;
  provider: 'cos';
  totalStorage: number;
  referenced: number;
  orphaned: number;
  orphanedFiles?: string[];
  orphanedFilesTruncated?: boolean;
  deleted: number;
  errors?: string[];
}

export interface GcJobState {
  jobId: string | null;
  status: GcStatus;
  dryRun: boolean;
  phase: GcPhase;
  progressMessage: string;
  listedCount: number;
  referencedCount: number;
  orphanedCount: number;
  deletedCount: number;
  startedAt: string | null;
  finishedAt: string | null;
  result: GcResult | null;
  error: string | null;
}

export interface QueryableDb {
  query: (sql: string) => Promise<{ rows: Array<{ file_name?: string }> }>;
}

export interface ReleasableDbClient extends QueryableDb {
  release: () => void;
}

export interface CosClientLike {
  getBucket: (
    params: {
      Bucket: string;
      Region: string;
      Prefix: string;
      Marker?: string;
      MaxKeys: number;
    },
    callback: (err: any, data: any) => void
  ) => void;
  deleteMultipleObject: (
    params: {
      Bucket: string;
      Region: string;
      Objects: Array<{ Key: string }>;
      Quiet?: boolean;
    },
    callback: (err: any, data: any) => void
  ) => void;
}

export interface CosConfig {
  bucket: string;
  region: string;
  secretId: string;
  secretKey: string;
}

export interface StorageGcDeps {
  connectDb?: () => Promise<ReleasableDbClient>;
  getCosConfig?: () => CosConfig | null;
  createCosClient?: (cfg: CosConfig) => CosClientLike;
}

interface ScanTarget {
  table: string;
  column: string;
  optional: boolean;
}

const SCAN_TARGETS: ScanTarget[] = [
  { table: 'reports', column: 'content_html', optional: false },
  { table: 'news', column: 'content', optional: true },
  { table: 'articles', column: 'content_html', optional: true },
  { table: 'report_submissions', column: 'content_html', optional: true },
];

/**
 * 在 PostgreSQL 侧直接通过 regexp_matches 提取被引用的 report-images 文件名，
 * 避免将数百 MB 的完整 HTML 正文拉入 Node.js 堆内存触发 OOM / PM2 内存重启。
 */
export async function collectReferencedImagesFromDb(dbClient: QueryableDb): Promise<Set<string>> {
  const referencedSet = new Set<string>();

  for (const target of SCAN_TARGETS) {
    const sql = `
      SELECT DISTINCT m[1] AS file_name
      FROM ${target.table},
           regexp_matches(${target.column}, 'report-images/([a-zA-Z0-9_.-]+)', 'g') AS m
      WHERE ${target.column} LIKE '%report-images/%'
    `;
    try {
      const res = await dbClient.query(sql);
      for (const row of res.rows) {
        if (row.file_name) {
          referencedSet.add(row.file_name);
        }
      }
    } catch (err: any) {
      // 仅当可选表确实不存在 (42P01: undefined_table) 时跳过；
      // 其他数据库错误必须中止 GC，防止在扫描不完整的情况下误删正常图片。
      if (target.optional && err?.code === '42P01') {
        continue;
      }
      throw err;
    }
  }

  return referencedSet;
}

/**
 * 分页枚举 COS report-images/ 目录下的全部文件名
 */
export async function listCosReportImages(
  cos: CosClientLike,
  bucket: string,
  region: string,
  onProgress?: (listedCount: number) => void
): Promise<string[]> {
  const allFiles: string[] = [];
  let marker: string | undefined = undefined;

  do {
    const result: any = await new Promise((resolve, reject) => {
      cos.getBucket(
        {
          Bucket: bucket,
          Region: region,
          Prefix: REPORT_IMAGES_PREFIX,
          Marker: marker,
          MaxKeys: 1000,
        },
        (err, data) => (err ? reject(err) : resolve(data))
      );
    });

    const contents = result?.Contents || [];
    for (const item of contents) {
      const key: string | undefined = item?.Key;
      if (key && key.startsWith(REPORT_IMAGES_PREFIX) && key.length > REPORT_IMAGES_PREFIX.length) {
        const fileName = key.slice(REPORT_IMAGES_PREFIX.length);
        if (fileName) allFiles.push(fileName);
      }
    }

    onProgress?.(allFiles.length);

    const isTruncated = result?.IsTruncated === 'true' || result?.IsTruncated === true;
    if (isTruncated) {
      const nextMarker: string | undefined = result?.NextMarker;
      if (!nextMarker || nextMarker === marker) {
        throw new Error('COS 枚举分页异常: IsTruncated 为 true 但 NextMarker 未推进');
      }
      marker = nextMarker;
    } else {
      marker = undefined;
    }
  } while (marker);

  return allFiles;
}

/**
 * 使用 Quiet 模式分批删除 COS 孤儿图片，降低单批 XML 响应解析开销并准确统计部分失败
 */
export async function deleteCosReportImages(
  cos: CosClientLike,
  bucket: string,
  region: string,
  fileNames: string[],
  onProgress?: (deletedCount: number) => void
): Promise<{ deletedCount: number; errors: string[] }> {
  let deletedCount = 0;
  const errors: string[] = [];

  for (let i = 0; i < fileNames.length; i += COS_DELETE_BATCH_SIZE) {
    const batch = fileNames.slice(i, i + COS_DELETE_BATCH_SIZE);
    const objects = batch.map((f) => ({ Key: `${REPORT_IMAGES_PREFIX}${f}` }));

    try {
      const data: any = await new Promise((resolve, reject) => {
        cos.deleteMultipleObject(
          {
            Bucket: bucket,
            Region: region,
            Objects: objects,
            Quiet: true,
          },
          (err, res) => (err ? reject(err) : resolve(res))
        );
      });

      const batchErrors = Array.isArray(data?.Error) ? data.Error : [];
      const succeeded = Math.max(0, batch.length - batchErrors.length);
      deletedCount += succeeded;

      if (batchErrors.length > 0) {
        const sample = batchErrors
          .slice(0, 3)
          .map((e: any) => `${e.Key || 'unknown'}(${e.Code || e.Message || 'error'})`)
          .join(', ');
        errors.push(`第 ${Math.floor(i / COS_DELETE_BATCH_SIZE) + 1} 批有 ${batchErrors.length} 个对象删除失败: ${sample}`);
      }
    } catch (err: any) {
      errors.push(`COS 批量删除异常: ${err?.message || JSON.stringify(err)}`);
    }

    onProgress?.(deletedCount);
  }

  return { deletedCount, errors };
}

function getDefaultCosConfig(): CosConfig | null {
  const bucket = process.env.COS_BUCKET;
  const region = process.env.COS_REGION;
  const secretId = process.env.COS_SECRET_ID;
  const secretKey = process.env.COS_SECRET_KEY;
  if (!bucket || !region || !secretId || !secretKey) {
    return null;
  }
  return { bucket, region, secretId, secretKey };
}

function createInitialState(): GcJobState {
  return {
    jobId: null,
    status: 'idle',
    dryRun: true,
    phase: 'idle',
    progressMessage: '',
    listedCount: 0,
    referencedCount: 0,
    orphanedCount: 0,
    deletedCount: 0,
    startedAt: null,
    finishedAt: null,
    result: null,
    error: null,
  };
}

/**
 * 创建单进程异步 Storage GC 任务管理器：
 * 彻底规避 Nginx 60s 网关超时与并发重入，并向前端实时暴露扫描/清理进度。
 */
export function createStorageGcManager() {
  let state: GcJobState = createInitialState();
  let currentPromise: Promise<void> | null = null;

  const getState = (): GcJobState => ({
    ...state,
    result: state.result ? { ...state.result } : null,
  });

  const startJob = (
    dryRun: boolean,
    deps: StorageGcDeps = {}
  ): { alreadyRunning: boolean; state: GcJobState } => {
    const getCosConfig = deps.getCosConfig ?? getDefaultCosConfig;
    const cosConfig = getCosConfig();
    if (!cosConfig) {
      throw new Error('未检测到有效的对象存储配置（COS）');
    }

    if (state.status === 'running') {
      return { alreadyRunning: true, state: getState() };
    }

    const connectDb = deps.connectDb ?? (() => pool.connect());
    const createCosClient =
      deps.createCosClient ??
      ((cfg: CosConfig) =>
        new COS({
          SecretId: cfg.secretId,
          SecretKey: cfg.secretKey,
          Timeout: COS_REQUEST_TIMEOUT_MS,
        }));

    const jobId = `gc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    state = {
      jobId,
      status: 'running',
      dryRun,
      phase: 'scanning_db',
      progressMessage: '正在扫描数据库图片引用...',
      listedCount: 0,
      referencedCount: 0,
      orphanedCount: 0,
      deletedCount: 0,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      result: null,
      error: null,
    };

    currentPromise = (async () => {
      try {
        // Phase 1: MARK — 在 DB 侧提取引用后立即释放连接，不长期占用连接池
        let referencedSet: Set<string>;
        const dbClient = await connectDb();
        try {
          referencedSet = await collectReferencedImagesFromDb(dbClient);
        } finally {
          dbClient.release();
        }

        state.referencedCount = referencedSet.size;
        state.phase = 'listing_cos';
        state.progressMessage = `数据库有效引用 ${referencedSet.size} 张，正在枚举 COS 存储桶文件...`;

        // Phase 2: SWEEP — 分页枚举 COS 对象
        const cos = createCosClient(cosConfig);
        const allStorageFiles = await listCosReportImages(
          cos,
          cosConfig.bucket,
          cosConfig.region,
          (listedCount) => {
            state.listedCount = listedCount;
            state.progressMessage = `正在枚举 COS 存储桶文件（已扫描 ${listedCount.toLocaleString()} 个）...`;
          }
        );

        // Phase 3: 计算孤儿文件集合
        const orphaned = allStorageFiles.filter((f) => !referencedSet.has(f));
        state.orphanedCount = orphaned.length;

        const orphanedPreview = orphaned.slice(0, MAX_ORPHAN_PREVIEW);
        const orphanedFilesTruncated = orphaned.length > MAX_ORPHAN_PREVIEW;

        if (dryRun || orphaned.length === 0) {
          state.status = 'completed';
          state.phase = 'completed';
          state.finishedAt = new Date().toISOString();
          state.progressMessage = dryRun
            ? `扫描完成，共发现 ${orphaned.length} 个孤儿图片`
            : '扫描完成，当前没有需要清理的孤儿图片';
          state.result = {
            success: true,
            dryRun,
            provider: 'cos',
            totalStorage: allStorageFiles.length,
            referenced: referencedSet.size,
            orphaned: orphaned.length,
            orphanedFiles: orphanedPreview,
            orphanedFilesTruncated,
            deleted: 0,
          };
          return;
        }

        // Phase 4: DELETE — 分批物理删除孤儿文件
        state.phase = 'deleting';
        state.progressMessage = `正在物理删除孤儿图片（0 / ${orphaned.length.toLocaleString()}）...`;

        const { deletedCount, errors } = await deleteCosReportImages(
          cos,
          cosConfig.bucket,
          cosConfig.region,
          orphaned,
          (deleted) => {
            state.deletedCount = deleted;
            state.progressMessage = `正在物理删除孤儿图片（已删除 ${deleted.toLocaleString()} / ${orphaned.length.toLocaleString()}）...`;
          }
        );

        state.status = 'completed';
        state.phase = 'completed';
        state.deletedCount = deletedCount;
        state.finishedAt = new Date().toISOString();
        state.progressMessage =
          errors.length === 0
            ? `清理完成，共删除 ${deletedCount.toLocaleString()} 张孤儿图片`
            : `清理完成（部分失败），已删除 ${deletedCount.toLocaleString()} / ${orphaned.length.toLocaleString()} 张`;
        state.result = {
          success: errors.length === 0,
          dryRun: false,
          provider: 'cos',
          totalStorage: allStorageFiles.length,
          referenced: referencedSet.size,
          orphaned: orphaned.length,
          deleted: deletedCount,
          errors: errors.length > 0 ? errors : undefined,
        };
      } catch (err: any) {
        const message = err?.message || 'Storage GC 执行异常';
        console.error('[StorageGC] 后台任务执行失败:', err);
        state.status = 'failed';
        state.phase = 'failed';
        state.finishedAt = new Date().toISOString();
        state.error = message;
        state.progressMessage = `执行失败: ${message}`;
      } finally {
        currentPromise = null;
      }
    })();

    return { alreadyRunning: false, state: getState() };
  };

  const waitForCurrentJob = async () => {
    if (currentPromise) {
      await currentPromise;
    }
  };

  return { getState, startJob, waitForCurrentJob };
}

const globalWithGc = global as typeof globalThis & {
  __gtbStorageGcManager?: ReturnType<typeof createStorageGcManager>;
};

export function getStorageGcManager() {
  if (!globalWithGc.__gtbStorageGcManager) {
    globalWithGc.__gtbStorageGcManager = createStorageGcManager();
  }
  return globalWithGc.__gtbStorageGcManager;
}
