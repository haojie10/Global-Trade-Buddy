import type { NextApiRequest, NextApiResponse } from 'next';
import { PoolClient } from 'pg';
import { withDb } from '../../../lib/api-handler';
import { getSession } from '../../../lib/auth';
import { CREDIT_RULES, validateCorporateEmail } from '../../../lib/credit-rules';
import { extractReportCompanyMeta } from '../../../lib/crm-service';

function trimOrNull(val: unknown, maxLen: number): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

async function contributeContactHandler(
  req: NextApiRequest,
  res: NextApiResponse,
  dbClient: PoolClient
) {
  const session = getSession(req);
  if (!session) {
    return res.status(401).json({ error: '未登录，请先登录后再提交联系人' });
  }

  const {
    reportId,
    contactName,
    email,
    jobTitle,
    department,
    phone,
    socialWhatsapp,
    socialWechat,
    socialLinkedin,
    notes,
  } = req.body || {};

  if (!reportId || typeof reportId !== 'string') {
    return res.status(400).json({ error: '缺少有效的报告 ID' });
  }

  const cleanName = trimOrNull(contactName, 255);
  if (!cleanName) {
    return res.status(400).json({ error: '请填写联系人姓名' });
  }

  // 强校验企业邮箱并拦截公共免费邮箱
  const emailCheck = validateCorporateEmail(typeof email === 'string' ? email : '');
  if (!emailCheck.valid || !emailCheck.normalizedEmail || !emailCheck.domain) {
    return res.status(400).json({ error: emailCheck.reason || '请填写有效的企业邮箱' });
  }

  // 校验报告是否存在并提取对应公司与域名
  const meta = await extractReportCompanyMeta(reportId, dbClient);
  if (!meta.exists) {
    return res.status(404).json({ error: '关联报告不存在' });
  }

  // 去重 1：检查 crm_contacts 是否已收录该邮箱
  const existingCrm = await dbClient.query(
    'SELECT id FROM crm_contacts WHERE LOWER(email) = $1 LIMIT 1',
    [emailCheck.normalizedEmail]
  );
  if (existingCrm.rows.length > 0) {
    return res.status(409).json({ error: '该企业邮箱已被平台收录，感谢您的热心分享！' });
  }

  // 去重 2：检查是否已有待审核的相同邮箱
  const existingPending = await dbClient.query(
    `SELECT id FROM crm_contact_contributions WHERE LOWER(email) = $1 AND status = 'pending' LIMIT 1`,
    [emailCheck.normalizedEmail]
  );
  if (existingPending.rows.length > 0) {
    return res.status(409).json({ error: '该邮箱已在管理员审核队列中，请勿重复提交' });
  }

  const websiteDomain = meta.websiteDomain || emailCheck.domain;
  const companyName = meta.companyName || meta.reportTitle;

  const insertRes = await dbClient.query(
    `INSERT INTO crm_contact_contributions (
       report_id, submitted_by, company_name, website_domain,
       contact_name, email, email_domain,
       job_title, department, phone,
       social_whatsapp, social_wechat, social_linkedin, notes,
       status, reward_credits
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'pending', $15)
     RETURNING id, report_id, company_name, website_domain, contact_name, email,
               job_title, department, phone, social_whatsapp, social_wechat, social_linkedin,
               notes, status, reward_credits, created_at`,
    [
      reportId,
      session.userId,
      companyName,
      websiteDomain,
      cleanName,
      emailCheck.normalizedEmail,
      emailCheck.domain,
      trimOrNull(jobTitle, 255),
      trimOrNull(department, 100),
      trimOrNull(phone, 100),
      trimOrNull(socialWhatsapp, 100),
      trimOrNull(socialWechat, 100),
      trimOrNull(socialLinkedin, 500),
      trimOrNull(notes, 1000),
      CREDIT_RULES.CONTACT_CONTRIBUTION_REWARD,
    ]
  );

  return res.status(201).json({
    success: true,
    message: `提交成功！管理员验证通过后将自动为您发放 +${CREDIT_RULES.CONTACT_CONTRIBUTION_REWARD} Credits。`,
    contribution: insertRes.rows[0],
  });
}

export default withDb(contributeContactHandler, {
  methods: ['POST'],
});
