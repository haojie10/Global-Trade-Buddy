import fs from 'fs';
import path from 'path';
import pool from './db';
import { extractRootDomain, cleanCompanyNameForLookup } from './domain-utils';

export { extractRootDomain, cleanCompanyNameForLookup } from './domain-utils';

export interface CrmContactItem {
  id: number | string;
  email: string;
  company_name: string;
  clean_company_name?: string;
  website?: string;
  website_domain?: string;
  contact_name?: string;
  job_title?: string;
  phone?: string;
  fax?: string;
  address?: string;
  zip_code?: string;
  country?: string;
  industry?: string;
  products?: string;
  verify_status: string;
  last_verified_at?: string | null;
  // CRM 画像预设字段 (支持后期补充丰富)
  gender?: string;
  birthday?: string;
  department?: string;
  social_linkedin?: string;
  social_whatsapp?: string;
  social_wechat?: string;
  notes?: string;
  // source_session 保留在后端，供内部业务使用，前端不予展示
  source_session?: string;
}

/**
 * 格式化输出: 严格过滤内部溯源字段 (source_session)，供所有面向终端用户的接口复用
 */
export function sanitizeContactForFrontend(c: any) {
  return {
    id: c.id,
    email: c.email,
    company_name: c.company_name,
    contact_name: c.contact_name || '',
    job_title: c.job_title || '',
    phone: c.phone || '',
    fax: c.fax || '',
    address: c.address || '',
    country: c.country || '',
    industry: c.industry || '',
    products: c.products || '',
    website_domain: c.website_domain || '',
    verify_status: c.verify_status || 'unverified',
    last_verified_at: c.last_verified_at || null,
    gender: c.gender || 'unknown',
    birthday: c.birthday || '',
    department: c.department || '',
    social_linkedin: c.social_linkedin || '',
    social_whatsapp: c.social_whatsapp || '',
    social_wechat: c.social_wechat || '',
    notes: c.notes || '',
  };
}

// 寻找本地 contacts.db 路径
function getSqliteDbPath(): string | null {
  const candidatePaths = [
    process.env.CONTACTS_DB_PATH,
    path.resolve(process.cwd(), '../客户邮箱/contacts.db'),
    path.resolve(process.cwd(), 'data/contacts.db'),
    path.resolve(process.cwd(), 'contacts.db'),
    path.resolve('/home/ubuntu/data/contacts.db'),
  ].filter(Boolean) as string[];

  for (const p of candidatePaths) {
    if (fs.existsSync(p)) {
      return p;
    }
  }
  return null;
}

// SQLite 查询适配器
function querySqlite(dbPath: string, sql: string, params: any[] = []): any[] {
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(dbPath, { readOnly: false });
    const stmt = db.prepare(sql);
    const rows = stmt.all(...params);
    db.close();
    return rows;
  } catch {
    const { execFileSync } = require('child_process');
    const pyScript = `
import sqlite3, json, sys
conn = sqlite3.connect(sys.argv[1])
cur = conn.cursor()
sql = sys.argv[2]
params = json.loads(sys.argv[3])
cur.execute(sql, params)
cols = [col[0] for col in cur.description] if cur.description else []
rows = [dict(zip(cols, r)) for r in cur.fetchall()]
conn.close()
print(json.dumps(rows))
`;
    const out = execFileSync('python3', ['-c', pyScript, dbPath, sql, JSON.stringify(params)], {
      encoding: 'utf-8',
      timeout: 5000,
    });
    return JSON.parse(out);
  }
}

// SQLite 更新适配器
function executeSqlite(dbPath: string, sql: string, params: any[] = []): boolean {
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(dbPath, { readOnly: false });
    const stmt = db.prepare(sql);
    stmt.run(...params);
    db.close();
    return true;
  } catch {
    const { execFileSync } = require('child_process');
    const pyScript = `
import sqlite3, json, sys
conn = sqlite3.connect(sys.argv[1])
cur = conn.cursor()
sql = sys.argv[2]
params = json.loads(sys.argv[3])
cur.execute(sql, params)
conn.commit()
conn.close()
`;
    execFileSync('python3', ['-c', pyScript, dbPath, sql, JSON.stringify(params)], {
      encoding: 'utf-8',
      timeout: 5000,
    });
    return true;
  }
}

/**
 * 提取报告对应的目标企业名称与纯净根域名
 */
export async function extractReportCompanyMeta(
  reportId: string,
  dbClient?: any
): Promise<{
  exists: boolean;
  reportTitle: string;
  category: string;
  companyName: string;
  cleanCompanyName: string;
  websiteDomain: string;
}> {
  const client = dbClient || (await pool.connect());
  const releaseNeeded = !dbClient;

  try {
    const res = await client.query(
      `SELECT r.title, r.category, r.content_html, e.canonical_name 
       FROM reports r
       LEFT JOIN entities e ON r.primary_entity_id = e.id
       WHERE r.id = $1`,
      [reportId]
    );

    if (res.rows.length === 0) {
      return {
        exists: false,
        reportTitle: '',
        category: '',
        companyName: '',
        cleanCompanyName: '',
        websiteDomain: '',
      };
    }

    const reportHtml = res.rows[0].content_html || '';
    const reportTitle = res.rows[0].title || '';
    const category = res.rows[0].category || '';
    const primaryEntityName = res.rows[0].canonical_name || '';

    let websiteUrl = '';
    let metaCompanyName = '';

    if (reportHtml) {
      const siteMatch = reportHtml.match(/<meta[^>]*?name=["']company_website["'][^>]*?content=["']([^"']*?)["']/i);
      if (siteMatch) websiteUrl = siteMatch[1].trim();

      const compMatch = reportHtml.match(/<meta[^>]*?name=["']company_name["'][^>]*?content=["']([^"']*?)["']/i);
      if (compMatch) metaCompanyName = compMatch[1].trim();
    }

    const websiteDomain = extractRootDomain(websiteUrl);
    const companyName = metaCompanyName || primaryEntityName || reportTitle.split(/ - | 360°/)[0].trim();
    const cleanCompanyName = cleanCompanyNameForLookup(companyName);

    return {
      exists: true,
      reportTitle,
      category,
      companyName,
      cleanCompanyName,
      websiteDomain,
    };
  } finally {
    if (releaseNeeded && client.release) {
      client.release();
    }
  }
}

/**
 * 根据报告 ID 检索关联联系人（PostgreSQL 生产主库优先，非测试环境降级本地 SQLite）
 */
export async function getContactsForReport(reportId: string, dbClient?: any): Promise<{
  companyName: string;
  websiteDomain: string;
  contacts: CrmContactItem[];
}> {
  const client = dbClient || (await pool.connect());
  const releaseNeeded = !dbClient;

  try {
    const meta = await extractReportCompanyMeta(reportId, client);
    const { companyName, cleanCompanyName: cleanComp, websiteDomain } = meta;

    let contacts: CrmContactItem[] = [];

    // 1. 优先从 PostgreSQL crm_contacts 主库检索（含 UGC 审核通过的新增联系人）
    try {
      if (websiteDomain) {
        const pgRes = await client.query(
          `SELECT id, email, company_name, clean_company_name, website, website_domain,
                  contact_name, job_title, phone, fax, address, zip_code, country,
                  industry, products, verify_status, last_verified_at,
                  gender, birthday, department, social_linkedin, social_whatsapp, social_wechat, notes,
                  source_session
           FROM crm_contacts 
           WHERE (website_domain = $1 OR email_domain = $1)
             AND COALESCE(verify_status, 'unverified') != 'invalid'
           ORDER BY
             CASE verify_status
               WHEN 'valid' THEN 1
               WHEN 'risky' THEN 2
               WHEN 'catch_all' THEN 2
               ELSE 3
             END ASC,
             last_verified_at DESC NULLS LAST,
             id ASC`,
          [websiteDomain]
        );
        contacts = pgRes.rows;
      }

      if (contacts.length === 0 && cleanComp && cleanComp.length >= 3) {
        const pgRes = await client.query(
          `SELECT id, email, company_name, clean_company_name, website, website_domain,
                  contact_name, job_title, phone, fax, address, zip_code, country,
                  industry, products, verify_status, last_verified_at,
                  gender, birthday, department, social_linkedin, social_whatsapp, social_wechat, notes,
                  source_session
           FROM crm_contacts 
           WHERE clean_company_name = $1
             AND COALESCE(verify_status, 'unverified') != 'invalid'
           ORDER BY
             CASE verify_status
               WHEN 'valid' THEN 1
               WHEN 'risky' THEN 2
               WHEN 'catch_all' THEN 2
               ELSE 3
             END ASC,
             last_verified_at DESC NULLS LAST,
             id ASC`,
          [cleanComp]
        );
        contacts = pgRes.rows;
      }
    } catch {
      // 容错处理：若 PG 尚未建表或未同步，静默降级
    }

    // 2. 若 PG 无结果且非自动化测试环境，降级查询本地 SQLite
    if (contacts.length === 0 && process.env.NODE_ENV !== 'test') {
      const sqlitePath = getSqliteDbPath();
      if (sqlitePath) {
        try {
          if (websiteDomain) {
            contacts = querySqlite(
              sqlitePath,
              `SELECT id, email, company_name, clean_company_name, website, website_domain,
                      contact_name, job_title, phone, fax, address, zip_code, country,
                      industry, products, verify_status, last_verified_at,
                      gender, birthday, department, social_linkedin, social_whatsapp, notes,
                      source_session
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
                 id ASC`,
              [websiteDomain, websiteDomain]
            );
          }

          if (contacts.length === 0 && cleanComp && cleanComp.length >= 3) {
            contacts = querySqlite(
              sqlitePath,
              `SELECT id, email, company_name, clean_company_name, website, website_domain,
                      contact_name, job_title, phone, fax, address, zip_code, country,
                      industry, products, verify_status, last_verified_at,
                      gender, birthday, department, social_linkedin, social_whatsapp, notes,
                      source_session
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
                 id ASC`,
              [cleanComp]
            );
          }
        } catch (e) {
          console.error('[CRM Service] SQLite 查询出错:', e);
        }
      }
    }

    return {
      companyName,
      websiteDomain,
      contacts,
    };
  } finally {
    if (releaseNeeded && client.release) {
      client.release();
    }
  }
}

/**
 * 更新联系人验证状态
 */
export async function updateContactVerifyStatus(
  email: string,
  status: 'valid' | 'invalid' | 'risky' | 'catch_all' | 'unverified',
  provider: string = 'dns_mx_handshake'
): Promise<boolean> {
  const normEmail = email.trim().toLowerCase();
  let updated = false;

  // 1. 更新 PG 主库
  try {
    const pgClient = await pool.connect();
    try {
      await pgClient.query(
        `UPDATE crm_contacts 
         SET verify_status = $1, last_verified_at = NOW(), verify_provider = $2
         WHERE lower(email) = $3`,
        [status, provider, normEmail]
      );
      updated = true;
    } finally {
      pgClient.release();
    }
  } catch {
    // 忽略未同步时的错误
  }

  // 2. 更新本地 SQLite（非测试环境）
  if (process.env.NODE_ENV !== 'test') {
    const sqlitePath = getSqliteDbPath();
    if (sqlitePath) {
      try {
        executeSqlite(
          sqlitePath,
          `UPDATE crm_contacts 
           SET verify_status = ?, last_verified_at = CURRENT_TIMESTAMP, verify_provider = ?
           WHERE lower(email) = ?`,
          [status, provider, normEmail]
        );
        updated = true;
      } catch (e) {
        console.error('[CRM Service] SQLite 状态更新失败:', e);
      }
    }
  }

  return updated;
}
