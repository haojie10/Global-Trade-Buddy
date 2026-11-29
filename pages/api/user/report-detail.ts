import { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { getSession } from '../../../lib/auth';
import { localizeReportHtml } from '../../../lib/localize-report-assets';

// 核心详情读取逻辑（登录后全站报告免费在线阅读，不再扣除点数）
export async function getReportDetail(userId: string, reportId: string, dbClient: any) {
  // 1. 获取报告元数据与全文
  const reportRes = await dbClient.query(
    'SELECT id, title, category, market_region, summary, content_html FROM reports WHERE id = $1',
    [reportId]
  );

  if (reportRes.rows.length === 0) {
    throw new Error('报告未找到');
  }

  const report = reportRes.rows[0];

  // 2. 登录用户即可免费在线阅读所有报告
  const isUnlocked = Boolean(userId);

  // 查询收藏状态、已下载状态与联系人解锁状态（仅在已登录时查询，避免空 UUID 报错）
  const [favRes, downloadRes, contactUnlockRes] = userId
    ? await Promise.all([
        dbClient.query('SELECT id FROM favorites WHERE user_id = $1 AND report_id = $2', [userId, reportId]),
        dbClient.query('SELECT id FROM report_downloads WHERE user_id = $1 AND report_id = $2', [userId, reportId]),
        dbClient.query('SELECT id FROM report_contact_unlocks WHERE user_id = $1 AND report_id = $2', [userId, reportId]),
      ])
    : [{ rows: [] }, { rows: [] }, { rows: [] }];

  return {
    id: report.id,
    title: report.title,
    category: report.category,
    market_region: report.market_region,
    summary: report.summary,
    isUnlocked,
    isFavorite: favRes.rows.length > 0,
    hasDownloaded: downloadRes.rows.length > 0,
    contactsUnlocked: contactUnlockRes.rows.length > 0,
    content_html: isUnlocked ? localizeReportHtml(report.content_html) : null,
  };
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const session = getSession(req);
  if (!session) {
    return res.status(401).json({ error: '未登录，请先登录后操作' });
  }
  const userId = session.userId;
  const { reportId } = req.query;
  if (!reportId) {
    return res.status(400).json({ error: 'Missing reportId parameter' });
  }

  const dbClient = await pool.connect();

  try {
    const detail = await getReportDetail(userId as string, reportId as string, dbClient);
    return res.status(200).json(detail);
  } catch (err: any) {
    const safeMsg = process.env.NODE_ENV === 'production' ? '服务器内部错误' : err.message;
    return res.status(500).json({ error: safeMsg });
  } finally {
    dbClient.release();
  }
}
