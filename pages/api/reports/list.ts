import { NextApiRequest, NextApiResponse } from 'next';
import { PoolClient } from 'pg';
import { withDb } from '../../../lib/api-handler';
import { getSession } from '../../../lib/auth';
import pool from '../../../lib/db';
import { getHomeStats } from '../../../lib/home-stats-cache';
import { queryReportsPage } from '../../../lib/reports-query';

async function publicReportsListHandler(
  req: NextApiRequest,
  res: NextApiResponse,
  dbClient: PoolClient
) {
  const session = getSession(req);
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const category = typeof req.query.category === 'string' ? req.query.category : 'All';
  const region = typeof req.query.region === 'string' ? req.query.region : 'All';
  const industry = typeof req.query.industry === 'string' ? req.query.industry : 'All';
  const page = parseInt(String(req.query.page || '1'), 10) || 1;
  const pageSize = parseInt(String(req.query.pageSize || '20'), 10) || 20;

  const hasFilters = Boolean(
    q.trim() || (category && category !== 'All') || (region && region !== 'All') || (industry && industry !== 'All')
  );

  // 无筛选翻页时复用首页 5 分钟统计缓存总数，避免反复全表 COUNT(*)
  let cachedTotal: number | null = null;
  if (!hasFilters) {
    const stats = await getHomeStats(pool);
    if (stats && typeof stats.reports === 'number') {
      cachedTotal = stats.reports;
    }
  }

  const result = await queryReportsPage(dbClient, {
    page,
    pageSize,
    q,
    category,
    region,
    industry,
    userId: session?.userId || null,
    userRole: session?.role || 'guest',
    cachedTotal,
  });

  return res.status(200).json(result);
}

export default withDb(publicReportsListHandler, { methods: ['GET'] });
