import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getHomeStats, resetHomeStatsCache } from '../lib/home-stats-cache';
import { encodeSession } from '../lib/auth';

const mockPoolConnect = vi.fn();
const mockPoolQuery = vi.fn();

vi.mock('../lib/db', () => ({
  default: {
    connect: (...args: any[]) => mockPoolConnect(...args),
    query: (...args: any[]) => mockPoolQuery(...args),
  },
}));

describe('首页统计 SWR 缓存 (home-stats-cache)', () => {
  beforeEach(() => {
    resetHomeStatsCache();
  });

  it('TTL 内重复调用只查询一次数据库', async () => {
    const db = {
      query: vi.fn().mockResolvedValue({
        rows: [{ reports: 18617, news: 768, industries: 55 }],
      }),
    };

    const first = await getHomeStats(db);
    const second = await getHomeStats(db);

    expect(first).toEqual({ reports: 18617, news: 768, industries: 55 });
    expect(second).toEqual(first);
    expect(db.query).toHaveBeenCalledTimes(1);
  });

  it('无旧值且数据库失败时安全降级返回 null，且后续可重试', async () => {
    const db = {
      query: vi
        .fn()
        .mockRejectedValueOnce(new Error('db timeout'))
        .mockResolvedValueOnce({ rows: [{ reports: 100, news: 20, industries: 10 }] }),
    };

    const first = await getHomeStats(db);
    expect(first).toBeNull();

    const second = await getHomeStats(db);
    expect(second).toEqual({ reports: 100, news: 20, industries: 10 });
    expect(db.query).toHaveBeenCalledTimes(2);
  });
});

describe('首页 getServerSideProps 性能与负载约束', () => {
  beforeEach(() => {
    resetHomeStatsCache();
    mockPoolConnect.mockReset();
    mockPoolQuery.mockReset();
  });

  it('管理员登录访问首页时不返回死 props (allReports / latestArticles)，且绝不查询报告列表或新闻列表', async () => {
    const executedSql: string[] = [];
    const fakeClient = {
      query: vi.fn(async (sql: string) => {
        executedSql.push(sql);
        if (sql.includes('FROM users')) {
          return {
            rows: [
              {
                id: 'admin-1',
                role: 'admin',
                permanent_credits: 1000,
                subscription_credits: 0,
                free_quota: 1000,
                download_quota: 50,
                member_type: 'pro',
                nickname: 'Admin',
                email: 'admin@example.com',
              },
            ],
          };
        }
        return { rows: [] };
      }),
      release: vi.fn(),
    };
    mockPoolConnect.mockResolvedValue(fakeClient);
    mockPoolQuery.mockImplementation(async (sql: string) => {
      executedSql.push(sql);
      return { rows: [{ reports: 18617, news: 768, industries: 55 }] };
    });

    const { getServerSideProps } = await import('../pages/index');
    const cookieVal = encodeSession({ userId: 'admin-1', role: 'admin' });
    const resHeaders: Record<string, string> = {};
    const ctx: any = {
      req: { headers: { cookie: `gtb_session=${cookieVal}` }, cookies: { gtb_session: cookieVal } },
      res: { setHeader: (k: string, v: string) => { resHeaders[k] = v; } },
    };

    const result: any = await getServerSideProps(ctx);
    expect(result.props.userId).toBe('admin-1');
    expect(result.props.userRole).toBe('admin');
    expect(result.props.stats).toEqual({ reports: 18617, news: 768, industries: 55 });
    expect(result.props).not.toHaveProperty('allReports');
    expect(result.props).not.toHaveProperty('latestArticles');

    // 不应存在 ORDER BY r.created_at DESC 或 FROM news n 等列表查询
    const listQueries = executedSql.filter(
      (sql) => /ORDER BY\s+r\.created_at/i.test(sql) || /FROM\s+news\s+n/i.test(sql)
    );
    expect(listQueries).toEqual([]);
    expect(fakeClient.release).toHaveBeenCalledTimes(1);
  });

  it('游客访问且统计缓存已预热时，不获取数据库连接即可返回首页 props', async () => {
    mockPoolQuery.mockResolvedValue({
      rows: [{ reports: 18617, news: 768, industries: 55 }],
    });

    const { getServerSideProps } = await import('../pages/index');
    const ctx: any = {
      req: { headers: {}, cookies: {} },
      res: { setHeader: vi.fn() },
    };

    // 首次请求预热统计缓存，但游客无需 pool.connect()
    const first: any = await getServerSideProps(ctx);
    expect(first.props.userRole).toBe('guest');
    expect(first.props.stats).toEqual({ reports: 18617, news: 768, industries: 55 });
    expect(mockPoolConnect).not.toHaveBeenCalled();
    expect(mockPoolQuery).toHaveBeenCalledTimes(1);

    // 二次游客请求完全命中缓存，0 次 DB 查询、0 次 pool.connect
    const second: any = await getServerSideProps(ctx);
    expect(second.props.stats).toEqual({ reports: 18617, news: 768, industries: 55 });
    expect(mockPoolConnect).not.toHaveBeenCalled();
    expect(mockPoolQuery).toHaveBeenCalledTimes(1);
  });
});
