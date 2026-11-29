import type { NextApiRequest, NextApiResponse } from 'next';
import { PoolClient } from 'pg';
import { withDb } from '../../../../lib/api-handler';
import { getSession } from '../../../../lib/auth';
import {
  CREDIT_RULES,
  deductCredits,
  getUserCredits,
  InsufficientCreditsError,
} from '../../../../lib/credit-service';
import { getContactsForReport, sanitizeContactForFrontend } from '../../../../lib/crm-service';

async function unlockContactsHandler(
  req: NextApiRequest,
  res: NextApiResponse,
  dbClient: PoolClient
) {
  const session = getSession(req);
  if (!session) {
    return res.status(401).json({ error: '未登录，请先登录后操作' });
  }

  const reportId = req.query.id;
  if (!reportId || typeof reportId !== 'string') {
    return res.status(400).json({ error: '缺少有效的报告 ID' });
  }

  // 确认报告存在
  const reportRes = await dbClient.query('SELECT id, title FROM reports WHERE id = $1', [reportId]);
  if (reportRes.rows.length === 0) {
    return res.status(404).json({ error: '报告不存在' });
  }
  const reportTitle = reportRes.rows[0].title;

  const result = await getContactsForReport(reportId, dbClient);
  const sanitizedContacts = result.contacts.map(sanitizeContactForFrontend);

  // 管理员免扣直接解锁
  if (session.role === 'admin') {
    const balance = await getUserCredits(dbClient, session.userId);
    return res.status(200).json({
      success: true,
      isUnlocked: true,
      creditsCharged: 0,
      remainingCredits: balance.totalCredits,
      companyName: result.companyName,
      websiteDomain: result.websiteDomain,
      count: sanitizedContacts.length,
      contacts: sanitizedContacts,
    });
  }

  if (sanitizedContacts.length === 0) {
    return res.status(400).json({ error: '该报告暂未收录联系人，欢迎点击补充联系人赚取 10 Credits' });
  }

  await dbClient.query('BEGIN');
  try {
    // 幂等检查：是否已经解锁过该报告的客户联系人
    const existing = await dbClient.query(
      'SELECT id FROM report_contact_unlocks WHERE user_id = $1 AND report_id = $2 FOR UPDATE',
      [session.userId, reportId]
    );

    let creditsCharged = 0;
    let remainingCredits = 0;

    if (existing.rows.length > 0) {
      const balance = await getUserCredits(dbClient, session.userId);
      remainingCredits = balance.totalCredits;
    } else {
      const nextBalance = await deductCredits(dbClient, {
        userId: session.userId,
        amount: CREDIT_RULES.CONTACT_UNLOCK_COST,
        txType: 'contact_unlock',
        refId: reportId,
        description: `解锁客户联系人：${result.companyName || reportTitle}`,
      });

      await dbClient.query(
        `INSERT INTO report_contact_unlocks (user_id, report_id, credits_spent)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id, report_id) DO NOTHING`,
        [session.userId, reportId, CREDIT_RULES.CONTACT_UNLOCK_COST]
      );

      creditsCharged = CREDIT_RULES.CONTACT_UNLOCK_COST;
      remainingCredits = nextBalance.totalCredits;
    }

    await dbClient.query('COMMIT');

    return res.status(200).json({
      success: true,
      isUnlocked: true,
      creditsCharged,
      remainingCredits,
      companyName: result.companyName,
      websiteDomain: result.websiteDomain,
      count: sanitizedContacts.length,
      contacts: sanitizedContacts,
    });
  } catch (err: any) {
    await dbClient.query('ROLLBACK');
    if (err instanceof InsufficientCreditsError) {
      return res.status(400).json({
        error: `您的 Credits 余额不足（解锁客户联系人需消耗 ${CREDIT_RULES.CONTACT_UNLOCK_COST} Credits，当前剩余 ${err.available} Credits）。邀请好友或补充联系人可赚取更多 Credits。`,
        requiredCredits: CREDIT_RULES.CONTACT_UNLOCK_COST,
        availableCredits: err.available,
      });
    }
    throw err;
  }
}

export default withDb(unlockContactsHandler, {
  methods: ['POST'],
});
