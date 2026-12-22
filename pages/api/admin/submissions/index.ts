import { NextApiRequest, NextApiResponse } from 'next';
import { PoolClient } from 'pg';
import { withDb } from '../../../../lib/api-handler';
import { requireAdmin } from '../../../../lib/auth';

const VALID_STATUSES = new Set(['pending', 'approved', 'rejected', 'all']);

async function listSubmissionsHandler(
  req: NextApiRequest,
  res: NextApiResponse,
  dbClient: PoolClient
) {
  const adminSession = requireAdmin(req);
  if (!adminSession) {
    return res.status(403).json({ error: '权限不足，仅管理员可访问' });
  }

  const rawStatus = typeof req.query.status === 'string' ? req.query.status.trim() : 'pending';
  const status = VALID_STATUSES.has(rawStatus) ? rawStatus : 'pending';

  const params: any[] = [];
  let whereSql = '';
  if (status !== 'all') {
    params.push(status);
    whereSql = 'WHERE status = $1';
  }

  const listRes = await dbClient.query(
    `SELECT id, title, summary, category, company_name, submitter, status,
            review_note, reviewed_at, report_id, created_at
     FROM report_submissions
     ${whereSql}
     ORDER BY created_at DESC
     LIMIT 200`,
    params
  );

  const countRes = await dbClient.query(
    `SELECT status, COUNT(*)::int AS cnt
     FROM report_submissions
     GROUP BY status`
  );
  const counts: Record<string, number> = { pending: 0, approved: 0, rejected: 0 };
  for (const row of countRes.rows) {
    counts[row.status] = row.cnt;
  }

  return res.status(200).json({
    success: true,
    submissions: listRes.rows,
    counts,
  });
}

export default withDb(listSubmissionsHandler, { methods: ['GET'] });
