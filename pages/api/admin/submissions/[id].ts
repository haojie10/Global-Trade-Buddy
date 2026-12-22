import { NextApiRequest, NextApiResponse } from 'next';
import { PoolClient } from 'pg';
import { withDb } from '../../../../lib/api-handler';
import { requireAdmin } from '../../../../lib/auth';

async function getSubmissionDetailHandler(
  req: NextApiRequest,
  res: NextApiResponse,
  dbClient: PoolClient
) {
  const adminSession = requireAdmin(req);
  if (!adminSession) {
    return res.status(403).json({ error: '权限不足，仅管理员可访问' });
  }

  const id = typeof req.query.id === 'string' ? req.query.id.trim() : '';
  if (!id) {
    return res.status(400).json({ error: 'Missing submission id' });
  }

  const result = await dbClient.query(
    `SELECT id, title, summary, category, company_name, content_html, payload,
            submitter, status, review_note, reviewed_at, report_id, created_at
     FROM report_submissions
     WHERE id = $1`,
    [id]
  );

  if (result.rows.length === 0) {
    return res.status(404).json({ error: '未找到该投稿记录' });
  }

  return res.status(200).json({
    success: true,
    submission: result.rows[0],
  });
}

export default withDb(getSubmissionDetailHandler, { methods: ['GET'] });
