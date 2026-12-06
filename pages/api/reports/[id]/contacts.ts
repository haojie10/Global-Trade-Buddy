import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../../lib/db';
import { getSession } from '../../../../lib/auth';
import { CREDIT_RULES } from '../../../../lib/credit-rules';
import {
  getContactsForReport,
  extractRootDomain,
  cleanCompanyNameForLookup,
  sanitizeContactForFrontend,
} from '../../../../lib/crm-service';
import path from 'path';
import fs from 'fs';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const { id, search, domain: queryDomain, company: queryCompany, website: queryWebsite } = req.query;
  if (!id || typeof id !== 'string') {
    return res.status(400).json({ error: '缺少有效的报告 ID' });
  }

  try {
    // 沙盒测试页面（仅非生产环境）
    if (id === 'test-demo' && process.env.NODE_ENV !== 'production') {
      const rawDomain = ((queryDomain || queryWebsite || '') as string).trim();
      const rawCompany = ((queryCompany || search || '') as string).trim();
      const domain = extractRootDomain(rawDomain) || (rawDomain.includes('.') ? rawDomain.toLowerCase() : '');
      const cleanComp = cleanCompanyNameForLookup(rawCompany);

      const candidatePaths = [
        process.env.CONTACTS_DB_PATH,
        path.resolve(process.cwd(), '../客户邮箱/contacts.db'),
        path.resolve(process.cwd(), 'data/contacts.db'),
        path.resolve(process.cwd(), 'contacts.db'),
        path.resolve('/Users/jason/Documents/Antigravity/Project/客户邮箱/contacts.db'),
      ].filter(Boolean) as string[];

      let dbPath: string | null = null;
      for (const p of candidatePaths) {
        if (fs.existsSync(p)) {
          dbPath = p;
          break;
        }
      }

      let contacts: any[] = [];
      if (dbPath) {
        const { DatabaseSync } = require('node:sqlite');
        const db = new DatabaseSync(dbPath);
        if (domain) {
          contacts = db.prepare(`
            SELECT id, email, company_name, clean_company_name, website, website_domain,
                   contact_name, job_title, phone, fax, address, zip_code, country,
                   industry, products, verify_status, last_verified_at,
                   gender, birthday, department, social_linkedin, social_whatsapp, notes, source_session
            FROM crm_contacts
            WHERE (website_domain = ? OR email_domain = ?)
              AND COALESCE(verify_status, 'unverified') != 'invalid'
            ORDER BY
              CASE verify_status
                WHEN 'valid' THEN 1
                WHEN 'risky' THEN 2
                WHEN 'catch_all' THEN 2
                ELSE 3
              END ASC,
              last_verified_at DESC NULLS LAST,
              id ASC
            LIMIT 50
          `).all(domain, domain);
        }
        if (contacts.length === 0 && cleanComp && cleanComp.length >= 3) {
          contacts = db.prepare(`
            SELECT id, email, company_name, clean_company_name, website, website_domain,
                   contact_name, job_title, phone, fax, address, zip_code, country,
                   industry, products, verify_status, last_verified_at,
                   gender, birthday, department, social_linkedin, social_whatsapp, notes, source_session
            FROM crm_contacts
            WHERE clean_company_name = ?
              AND COALESCE(verify_status, 'unverified') != 'invalid'
            ORDER BY
              CASE verify_status
                WHEN 'valid' THEN 1
                WHEN 'risky' THEN 2
                WHEN 'catch_all' THEN 2
                ELSE 3
              END ASC,
              last_verified_at DESC NULLS LAST,
              id ASC
            LIMIT 50
          `).all(cleanComp);
        }
        db.close();
      }

      const sanitized = contacts.map(sanitizeContactForFrontend);
      return res.status(200).json({
        success: true,
        isUnlocked: true,
        unlockCost: CREDIT_RULES.CONTACT_UNLOCK_COST,
        companyName: rawCompany || rawDomain,
        websiteDomain: domain,
        count: sanitized.length,
        contacts: sanitized,
      });
    }

    const session = getSession(req);
    const dbClient = await pool.connect();

    try {
      const result = await getContactsForReport(id, dbClient);

      let isUnlocked = false;
      if (session) {
        if (session.role === 'admin') {
          isUnlocked = true;
        } else {
          const unlockRes = await dbClient.query(
            'SELECT id FROM report_contact_unlocks WHERE user_id = $1 AND report_id = $2',
            [session.userId, id]
          );
          isUnlocked = unlockRes.rows.length > 0;
        }
      }

      const sanitizedContacts = isUnlocked ? result.contacts.map(sanitizeContactForFrontend) : [];

      return res.status(200).json({
        success: true,
        isUnlocked,
        unlockCost: CREDIT_RULES.CONTACT_UNLOCK_COST,
        companyName: result.companyName,
        websiteDomain: result.websiteDomain,
        count: result.contacts.length,
        contacts: sanitizedContacts,
      });
    } finally {
      dbClient.release();
    }
  } catch (err: any) {
    console.error('[API /api/reports/[id]/contacts] 出错:', err);
    return res.status(500).json({
      error: '获取报告关联联系人失败',
      detail: process.env.NODE_ENV === 'production' ? undefined : err.message,
    });
  }
}
