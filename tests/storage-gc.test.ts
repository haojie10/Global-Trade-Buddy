import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  collectReferencedImagesFromDb,
  listCosReportImages,
  deleteCosReportImages,
  createStorageGcManager,
  MAX_ORPHAN_PREVIEW,
  type CosClientLike,
  type QueryableDb,
} from '../lib/storage-gc';

describe('collectReferencedImagesFromDb — 数据库侧正则提取，不拉取全量 HTML', () => {
  it('聚合 reports / news / articles / report_submissions 中引用的图片并去重', async () => {
    const executedSql: string[] = [];
    const mockDb: QueryableDb = {
      query: vi.fn(async (sql: string) => {
        executedSql.push(sql);
        if (sql.includes('FROM reports,')) {
          return { rows: [{ file_name: 'a.png' }, { file_name: 'b.jpg' }] };
        }
        if (sql.includes('FROM news,')) {
          return { rows: [{ file_name: 'b.jpg' }, { file_name: 'c.webp' }] };
        }
        if (sql.includes('FROM articles,')) {
          return { rows: [{ file_name: 'd.png' }] };
        }
        if (sql.includes('FROM report_submissions,')) {
          return { rows: [{ file_name: 'e.jpeg' }] };
        }
        return { rows: [] };
      }),
    };

    const refs = await collectReferencedImagesFromDb(mockDb);
    expect([...refs].sort()).toEqual(['a.png', 'b.jpg', 'c.webp', 'd.png', 'e.jpeg']);
    // 确保所有 SQL 都使用 regexp_matches 在 DB 侧提取文件名，而非 SELECT content_html
    for (const sql of executedSql) {
      expect(sql).toContain('regexp_matches');
      expect(sql).not.toMatch(/SELECT\s+content(_html)?\s+FROM/i);
    }
  });

  it('可选表不存在 (42P01) 时安全跳过，但真实 DB 错误必须向上抛出中止 GC', async () => {
    const missingTableErr = Object.assign(new Error('relation "articles" does not exist'), { code: '42P01' });
    const mockDbOk: QueryableDb = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM articles,') || sql.includes('FROM report_submissions,')) {
          throw missingTableErr;
        }
        if (sql.includes('FROM reports,')) return { rows: [{ file_name: 'keep.png' }] };
        return { rows: [] };
      }),
    };
    const refs = await collectReferencedImagesFromDb(mockDbOk);
    expect([...refs]).toEqual(['keep.png']);

    // 非 42P01 错误（如连接超时）绝不能吞掉，否则会导致误删正常图片
    const connErr = Object.assign(new Error('connection terminated'), { code: '57P01' });
    const mockDbFail: QueryableDb = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM articles,')) throw connErr;
        return { rows: [] };
      }),
    };
    await expect(collectReferencedImagesFromDb(mockDbFail)).rejects.toThrow('connection terminated');
  });
});

describe('listCosReportImages — 分页枚举 COS 对象与进度回调', () => {
  it('按 Marker 分页拉取全部文件并上报进度', async () => {
    const progressCounts: number[] = [];
    const cos: CosClientLike = {
      getBucket: vi.fn((params, cb) => {
        if (!params.Marker) {
          cb(null, {
            Contents: [
              { Key: 'report-images/' },
              { Key: 'report-images/img_1.png' },
              { Key: 'report-images/img_2.png' },
            ],
            IsTruncated: 'true',
            NextMarker: 'report-images/img_2.png',
          });
        } else {
          cb(null, {
            Contents: [{ Key: 'report-images/img_3.jpeg' }],
            IsTruncated: 'false',
          });
        }
      }),
      deleteMultipleObject: vi.fn(),
    };

    const files = await listCosReportImages(cos, 'bkt', 'ap-shanghai', (count) => {
      progressCounts.push(count);
    });
    expect(files).toEqual(['img_1.png', 'img_2.png', 'img_3.jpeg']);
    expect(progressCounts).toEqual([2, 3]);
  });

  it('当 IsTruncated 为 true 但 NextMarker 未推进时抛出异常防止死循环', async () => {
    const cos: CosClientLike = {
      getBucket: vi.fn((_params, cb) => {
        cb(null, {
          Contents: [{ Key: 'report-images/img_1.png' }],
          IsTruncated: 'true',
          NextMarker: undefined,
        });
      }),
      deleteMultipleObject: vi.fn(),
    };

    await expect(listCosReportImages(cos, 'bkt', 'ap-shanghai')).rejects.toThrow('NextMarker');
  });
});

describe('deleteCosReportImages — Quiet 模式分批删除与部分失败统计', () => {
  it('使用 Quiet: true 批量删除并正确扣除部分失败的对象数', async () => {
    const progress: number[] = [];
    const deleteCalls: any[] = [];
    const cos: CosClientLike = {
      getBucket: vi.fn(),
      deleteMultipleObject: vi.fn((params, cb) => {
        deleteCalls.push(params);
        // 模拟第 1 批有 1 个对象删除失败
        cb(null, {
          Error: [{ Key: 'report-images/bad.png', Code: 'AccessDenied', Message: 'denied' }],
        });
      }),
    };

    const res = await deleteCosReportImages(
      cos,
      'bkt',
      'ap-shanghai',
      ['ok1.png', 'ok2.png', 'bad.png'],
      (deleted) => progress.push(deleted)
    );

    expect(deleteCalls[0].Quiet).toBe(true);
    expect(deleteCalls[0].Objects).toHaveLength(3);
    expect(res.deletedCount).toBe(2);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]).toContain('bad.png');
    expect(progress).toEqual([2]);
  });
});

describe('createStorageGcManager — 异步任务状态机、防并发重入与预览截断', () => {
  let manager: ReturnType<typeof createStorageGcManager>;

  beforeEach(() => {
    manager = createStorageGcManager();
  });

  it('任务异步执行并在完成后保留结果，超出预览上限时自动截断 orphanedFiles', async () => {
    const totalOrphans = MAX_ORPHAN_PREVIEW + 50;
    const storageFiles = Array.from({ length: totalOrphans + 2 }, (_, i) => `img_${i}.png`);

    const deps = {
      connectDb: vi.fn(async () => ({
        query: vi.fn(async (sql: string) => {
          if (sql.includes('FROM reports,')) {
            return { rows: [{ file_name: 'img_0.png' }, { file_name: 'img_1.png' }] };
          }
          return { rows: [] };
        }),
        release: vi.fn(),
      })),
      getCosConfig: () => ({ bucket: 'bkt', region: 'ap-shanghai', secretId: 'id', secretKey: 'key' }),
      createCosClient: () => ({
        getBucket: vi.fn((_p, cb) => cb(null, {
          Contents: storageFiles.map((f) => ({ Key: `report-images/${f}` })),
          IsTruncated: 'false',
        })),
        deleteMultipleObject: vi.fn(),
      }),
    };

    const started = manager.startJob(true, deps);
    expect(started.alreadyRunning).toBe(false);
    expect(started.state.status).toBe('running');

    // 等待后台微任务链完成
    await manager.waitForCurrentJob();

    const finalState = manager.getState();
    expect(finalState.status).toBe('completed');
    expect(finalState.result?.totalStorage).toBe(totalOrphans + 2);
    expect(finalState.result?.referenced).toBe(2);
    expect(finalState.result?.orphaned).toBe(totalOrphans);
    expect(finalState.result?.orphanedFiles).toHaveLength(MAX_ORPHAN_PREVIEW);
    expect(finalState.result?.orphanedFilesTruncated).toBe(true);
    expect(finalState.result?.deleted).toBe(0);
    // 确保 DB 连接在扫描后已被释放
    const dbClient = await deps.connectDb.mock.results[0].value;
    expect(dbClient.release).toHaveBeenCalledTimes(1);
  });

  it('任务运行中再次触发时返回 alreadyRunning=true 而不重复启动', async () => {
    let resolveDb!: () => void;
    const gate = new Promise<void>((r) => { resolveDb = r; });

    const deps = {
      connectDb: vi.fn(async () => {
        await gate;
        return {
          query: vi.fn(async () => ({ rows: [] })),
          release: vi.fn(),
        };
      }),
      getCosConfig: () => ({ bucket: 'bkt', region: 'ap-shanghai', secretId: 'id', secretKey: 'key' }),
      createCosClient: () => ({
        getBucket: vi.fn((_p, cb) => cb(null, { Contents: [], IsTruncated: 'false' })),
        deleteMultipleObject: vi.fn(),
      }),
    };

    const first = manager.startJob(true, deps);
    const second = manager.startJob(false, deps);

    expect(first.alreadyRunning).toBe(false);
    expect(second.alreadyRunning).toBe(true);
    expect(second.state.jobId).toBe(first.state.jobId);
    expect(deps.connectDb).toHaveBeenCalledTimes(1);

    resolveDb();
    await manager.waitForCurrentJob();
    expect(manager.getState().status).toBe('completed');
  });

  it('缺少 COS 配置时同步抛出明确错误且不进入 running 状态', () => {
    const deps = {
      connectDb: vi.fn(),
      getCosConfig: () => null,
      createCosClient: vi.fn(),
    };

    expect(() => manager.startJob(true, deps)).toThrow('未检测到有效的对象存储配置');
    expect(manager.getState().status).toBe('idle');
  });

  it('DB 扫描失败时将任务状态置为 failed 并记录错误信息且释放连接', async () => {
    const release = vi.fn();
    const deps = {
      connectDb: vi.fn(async () => ({
        query: vi.fn(async () => { throw new Error('db crashed'); }),
        release,
      })),
      getCosConfig: () => ({ bucket: 'bkt', region: 'ap-shanghai', secretId: 'id', secretKey: 'key' }),
      createCosClient: vi.fn(),
    };

    manager.startJob(false, deps);
    await manager.waitForCurrentJob();

    const state = manager.getState();
    expect(state.status).toBe('failed');
    expect(state.phase).toBe('failed');
    expect(state.error).toContain('db crashed');
    expect(release).toHaveBeenCalledTimes(1);
    expect(deps.createCosClient).not.toHaveBeenCalled();
  });

  it('dryRun=false 时执行物理删除并正确汇总删除数量', async () => {
    const deleteMultipleObject = vi.fn((_p, cb) => cb(null, { Error: [] }));
    const deps = {
      connectDb: vi.fn(async () => ({
        query: vi.fn(async (sql: string) => {
          if (sql.includes('FROM reports,')) {
            return { rows: [{ file_name: 'keep.png' }] };
          }
          return { rows: [] };
        }),
        release: vi.fn(),
      })),
      getCosConfig: () => ({ bucket: 'bkt', region: 'ap-shanghai', secretId: 'id', secretKey: 'key' }),
      createCosClient: () => ({
        getBucket: vi.fn((_p, cb) =>
          cb(null, {
            Contents: [
              { Key: 'report-images/keep.png' },
              { Key: 'report-images/orphan_1.png' },
              { Key: 'report-images/orphan_2.jpeg' },
            ],
            IsTruncated: 'false',
          })
        ),
        deleteMultipleObject,
      }),
    };

    manager.startJob(false, deps);
    await manager.waitForCurrentJob();

    const state = manager.getState();
    expect(state.status).toBe('completed');
    expect(state.result).toEqual({
      success: true,
      dryRun: false,
      provider: 'cos',
      totalStorage: 3,
      referenced: 1,
      orphaned: 2,
      deleted: 2,
      errors: undefined,
    });
    expect(deleteMultipleObject).toHaveBeenCalledTimes(1);
    expect(deleteMultipleObject.mock.calls[0][0].Objects).toEqual([
      { Key: 'report-images/orphan_1.png' },
      { Key: 'report-images/orphan_2.jpeg' },
    ]);
  });
});
