import { createSwrCache, SwrCache } from './admin-contacts-cache';

export interface HomeStats {
  reports: number;
  news: number;
  industries: number;
}

type Queryable = { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> };

export const HOME_STATS_SQL = `
  SELECT
    (SELECT COUNT(*) FROM reports)::int AS reports,
    (SELECT COUNT(*) FROM news WHERE status = 'published')::int AS news,
    (SELECT COUNT(*) FROM industries)::int AS industries
`;

const HOME_STATS_TTL_MS = 5 * 60 * 1000;

// 挂在 global 上避免 Next.js 开发模式热更新重复创建缓存实例
const g = global as typeof globalThis & {
  __gtbHomeStatsCache?: { db: Queryable; cache: SwrCache<HomeStats | null> };
};

export async function getHomeStats(db: Queryable): Promise<HomeStats | null> {
  if (!g.__gtbHomeStatsCache || g.__gtbHomeStatsCache.db !== db) {
    g.__gtbHomeStatsCache = {
      db,
      cache: createSwrCache(async () => {
        const res = await db.query(HOME_STATS_SQL);
        return (res.rows[0] as HomeStats) || null;
      }, HOME_STATS_TTL_MS),
    };
  }

  try {
    return await g.__gtbHomeStatsCache.cache.get();
  } catch (err: any) {
    console.warn('[HomeStatsCache] 获取首页统计失败，已降级为空:', err?.message || err);
    return null;
  }
}

export function resetHomeStatsCache(): void {
  g.__gtbHomeStatsCache?.cache.invalidate();
  delete g.__gtbHomeStatsCache;
}
