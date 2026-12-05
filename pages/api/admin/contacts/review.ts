import type { NextApiRequest, NextApiResponse } from 'next';
import { PoolClient } from 'pg';
import { withDb } from '../../../../lib/api-handler';
import { requireAdmin } from '../../../../lib/auth';
import { CREDIT_RULES, grantCredits } from '../../../../lib/credit-service';
import { cleanCompanyNameForLookup } from '../../../../lib/domain-utils';
import pool from '../../../../lib/db';
import { getAdminContactsCaches } from '../../../../lib/admin-contacts-cache';

async function adminReviewContributionHandler(
  req: NextApiRequest,
  res: NextApiResponse,
  dbClient: PoolClient
) {
  const session = requireAdmin(req);
  if (!session) {
    return res.status(403).json({ error: '权限不足，仅管理员可审核' });
  }

  const { contributionId, action, reviewNote } = req.body || {};
  if (!contributionId || typeof contributionId !== 'string') {
    return res.status(400).json({ error: '缺少有效的 contributionId' });
  }
  if (action !== 'approve' && action !== 'reject') {
    return res.status(400).json({ error: 'action 必须为 approve 或 reject' });
  }

  const cleanNote = typeof reviewNote === 'string' && reviewNote.trim() ? reviewNote.trim().slice(0, 500) : null;

  await dbClient.query('BEGIN');
  try {
    // 1. 行锁读取贡献记录，防止并发重复审核发点
    const contribRes = await dbClient.query(
      'SELECT * FROM crm_contact_contributions WHERE id = $1 FOR UPDATE',
      [contributionId]
    );

    if (contribRes.rows.length === 0) {
      await dbClient.query('ROLLBACK');
      return res.status(404).json({ error: '未找到该联系人提交记录' });
    }

    const contrib = contribRes.rows[0];
    if (contrib.status !== 'pending') {
      await dbClient.query('ROLLBACK');
      return res.status(409).json({ error: `该提交已处理（当前状态：${contrib.status}），无法重复审核` });
    }

    if (action === 'reject') {
      await dbClient.query(
        `UPDATE crm_contact_contributions
         SET status = 'rejected',
             reviewed_by = $1,
             reviewed_at = NOW(),
             review_note = $2,
             updated_at = NOW()
         WHERE id = $3`,
        [session.userId, cleanNote, contributionId]
      );
      await dbClient.query('COMMIT');
      return res.status(200).json({
        success: true,
        status: 'rejected',
        rewardGranted: 0,
      });
    }

    // 2. 审核通过：写入/补全 crm_contacts 主表，使其立即出现在对应客户报告中
    const cleanComp = cleanCompanyNameForLookup(contrib.company_name || '');
    const upsertRes = await dbClient.query(
      `INSERT INTO crm_contacts (
         email, company_name, clean_company_name, website_domain, email_domain,
         contact_name, job_title, department, phone,
         social_whatsapp, social_wechat, social_linkedin, notes,
         verify_status, last_verified_at, verify_provider
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'valid', NOW(), 'admin_review')
       ON CONFLICT (email) DO UPDATE SET
         contact_name = COALESCE(NULLIF(crm_contacts.contact_name, ''), EXCLUDED.contact_name),
         job_title = COALESCE(NULLIF(crm_contacts.job_title, ''), EXCLUDED.job_title),
         department = COALESCE(NULLIF(crm_contacts.department, ''), EXCLUDED.department),
         phone = COALESCE(NULLIF(crm_contacts.phone, ''), EXCLUDED.phone),
         social_whatsapp = COALESCE(NULLIF(crm_contacts.social_whatsapp, ''), EXCLUDED.social_whatsapp),
         social_wechat = COALESCE(NULLIF(crm_contacts.social_wechat, ''), EXCLUDED.social_wechat),
         social_linkedin = COALESCE(NULLIF(crm_contacts.social_linkedin, ''), EXCLUDED.social_linkedin),
         notes = COALESCE(NULLIF(crm_contacts.notes, ''), EXCLUDED.notes),
         verify_status = 'valid',
         last_verified_at = NOW(),
         verify_provider = 'admin_review',
         updated_at = NOW()
       RETURNING id`,
      [
        contrib.email,
        contrib.company_name,
        cleanComp,
        contrib.website_domain || contrib.email_domain,
        contrib.email_domain,
        contrib.contact_name,
        contrib.job_title || '',
        contrib.department || '',
        contrib.phone || '',
        contrib.social_whatsapp || '',
        contrib.social_wechat || '',
        contrib.social_linkedin || '',
        contrib.notes || '',
      ]
    );

    const crmContactId = upsertRes.rows[0].id;
    const rewardAmount = Number(contrib.reward_credits || CREDIT_RULES.CONTACT_CONTRIBUTION_REWARD);

    // 3. 给提交用户发放 +10 Credits（无限累计，写入流水）
    const nextBalance = await grantCredits(dbClient, {
      userId: contrib.submitted_by,
      amount: rewardAmount,
      txType: 'contact_contribution',
      refId: contributionId,
      description: `补充客户联系人审核通过奖励：${contrib.contact_name} (${contrib.email})`,
    });

    // 4. 更新贡献记录状态
    await dbClient.query(
      `UPDATE crm_contact_contributions
       SET status = 'approved',
           reviewed_by = $1,
           reviewed_at = NOW(),
           review_note = $2,
           crm_contact_id = $3,
           updated_at = NOW()
       WHERE id = $4`,
      [session.userId, cleanNote, crmContactId, contributionId]
    );

    await dbClient.query('COMMIT');

    // 新增联系人后让后台全局统计缓存失效
    getAdminContactsCaches(pool).stats.invalidate();

    return res.status(200).json({
      success: true,
      status: 'approved',
      crmContactId,
      rewardGranted: rewardAmount,
      submitterCredits: nextBalance.totalCredits,
    });
  } catch (err) {
    await dbClient.query('ROLLBACK');
    throw err;
  }
}

export default withDb(adminReviewContributionHandler, {
  methods: ['POST'],
});
