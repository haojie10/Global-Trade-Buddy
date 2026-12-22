import { NextApiRequest, NextApiResponse } from 'next';
import { PoolClient } from 'pg';
import { withDb } from '../../../../lib/api-handler';
import { requireAdmin } from '../../../../lib/auth';
import { publishReportInTx, runPostPublishSideEffects } from '../../../../lib/report-publisher';

async function reviewSubmissionHandler(
  req: NextApiRequest,
  res: NextApiResponse,
  dbClient: PoolClient
) {
  const adminSession = requireAdmin(req);
  if (!adminSession) {
    return res.status(403).json({ error: '权限不足，仅管理员可审核' });
  }

  const { id, action, reviewNote } = req.body || {};
  if (!id || typeof id !== 'string') {
    return res.status(400).json({ error: '缺少有效的投稿 ID' });
  }
  if (action !== 'approve' && action !== 'reject') {
    return res.status(400).json({ error: 'action 必须为 approve 或 reject' });
  }

  const cleanNote = typeof reviewNote === 'string' && reviewNote.trim()
    ? reviewNote.trim().slice(0, 500)
    : null;

  await dbClient.query('BEGIN');

  const subRes = await dbClient.query(
    `SELECT id, title, summary, content_html, status
     FROM report_submissions
     WHERE id = $1
     FOR UPDATE`,
    [id]
  );

  if (subRes.rows.length === 0) {
    await dbClient.query('ROLLBACK');
    return res.status(404).json({ error: '未找到该投稿记录' });
  }

  const submission = subRes.rows[0];
  if (submission.status !== 'pending') {
    await dbClient.query('ROLLBACK');
    return res.status(409).json({ error: `该投稿当前状态为 ${submission.status}，无法重复审核` });
  }

  if (action === 'reject') {
    await dbClient.query(
      `UPDATE report_submissions
       SET status = 'rejected',
           review_note = $1,
           reviewed_at = NOW()
       WHERE id = $2`,
      [cleanNote, id]
    );
    await dbClient.query('COMMIT');
    return res.status(200).json({
      success: true,
      status: 'rejected',
      message: '已拒绝该投稿',
    });
  }

  // action === 'approve'：在同一事务内走标准发布流程上线
  const pubResult = await publishReportInTx(dbClient, {
    title: submission.title,
    summary: submission.summary || '',
    contentHtml: submission.content_html,
  });

  await dbClient.query(
    `UPDATE report_submissions
     SET status = 'approved',
         review_note = $1,
         reviewed_at = NOW(),
         report_id = $2
     WHERE id = $3`,
    [cleanNote, pubResult.id, id]
  );

  await dbClient.query('COMMIT');
  await runPostPublishSideEffects(dbClient, pubResult.sideEffects);

  return res.status(200).json({
    success: true,
    status: 'approved',
    reportId: pubResult.id,
    ignoredCategories: pubResult.ignoredCategories,
    message: '审核通过，报告已上线',
  });
}

export default withDb(reviewSubmissionHandler, { methods: ['POST'] });
