import type { NextApiRequest, NextApiResponse } from 'next';
import { PoolClient } from 'pg';
import { withDb } from '../../../../lib/api-handler';
import { requireAdmin } from '../../../../lib/auth';

async function adminContributionsHandler(
  req: NextApiRequest,
  res: NextApiResponse,
  dbClient: PoolClient
) {
  const session = requireAdmin(req);
  if (!session) {
    return res.status(403).json({ error: '权限不足，仅管理员可访问' });
  }

  const statusFilter = (req.query.status as string) || 'pending';
  const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(req.query.pageSize as string, 10) || 20));
  const offset = (page - 1) * pageSize;

  const whereClauses: string[] = [];
  const params: any[] = [];
  if (statusFilter && statusFilter !== 'all' && ['pending', 'approved', 'rejected'].includes(statusFilter)) {
    whereClauses.push(`c.status = $1`);
    params.push(statusFilter);
  }
  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  const [countsRes, listRes] = await Promise.all([
    dbClient.query(`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
        COUNT(*) FILTER (WHERE status = 'approved')::int AS approved,
        COUNT(*) FILTER (WHERE status = 'rejected')::int AS rejected
      FROM crm_contact_contributions
    `),
    dbClient.query(
      `SELECT c.id, c.report_id, c.submitted_by, c.company_name, c.website_domain,
              c.contact_name, c.email, c.email_domain, c.job_title, c.department,
              c.phone, c.social_whatsapp, c.social_wechat, c.social_linkedin, c.notes,
              c.status, c.reward_credits, c.reviewed_by, c.reviewed_at, c.review_note,
              c.crm_contact_id, c.created_at,
              r.title AS report_title,
              u.email AS submitter_email,
              u.nickname AS submitter_nickname
       FROM crm_contact_contributions c
       LEFT JOIN reports r ON c.report_id = r.id
       LEFT JOIN users u ON c.submitted_by = u.id
       ${whereSql}
       ORDER BY c.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pageSize, offset]
    ),
  ]);

  const counts = countsRes.rows[0] || { total: 0, pending: 0, approved: 0, rejected: 0 };
  const filteredTotal =
    statusFilter === 'pending'
      ? counts.pending
      : statusFilter === 'approved'
        ? counts.approved
        : statusFilter === 'rejected'
          ? counts.rejected
          : counts.total;

  return res.status(200).json({
    success: true,
    counts,
    data: listRes.rows,
    pagination: {
      page,
      pageSize,
      total: filteredTotal,
      totalPages: Math.max(1, Math.ceil(filteredTotal / pageSize)),
    },
  });
}

export default withDb(adminContributionsHandler, {
  methods: ['GET'],
});
