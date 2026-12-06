import { NextApiRequest, NextApiResponse } from 'next';
import { PoolClient } from 'pg';
import { withDb } from '../../../../lib/api-handler';
import { requireAdmin } from '../../../../lib/auth';
import pool from '../../../../lib/db';
import {
  getAdminContactsCaches,
  matchReportsForContact,
  ReportMaps,
  ContactStats,
} from '../../../../lib/admin-contacts-cache';

/**
 * GET /api/admin/contacts
 *
 * 引用判定与前台报告页 (crm-service.ts) 逻辑保持一致:
 *   优先级 1: 报告企业官网顶级域名 == 买手 website_domain
 *   优先级 2: 报告纯净公司名称 == 买手 clean_company_name
 *
 * 性能：报告引用映射与全局统计走进程内缓存（lib/admin-contacts-cache.ts），
 * 传 ?refresh=1 可强制刷新。
 */
async function contactsHandler(req: NextApiRequest, res: NextApiResponse, dbClient: PoolClient) {
  const session = requireAdmin(req);
  if (!session) {
    return res.status(403).json({ error: '权限不足，仅管理员可访问' });
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
  const pageSize = Math.max(1, Math.min(100, parseInt(req.query.pageSize as string, 10) || 20));
  const offset = (page - 1) * pageSize;

  const search = (req.query.search as string || '').trim();
  const searchType = (req.query.searchType as string || 'all').trim();
  const refStatus = (req.query.refStatus as string || 'all').trim();
  const verifyStatus = (req.query.verifyStatus as string || 'all').trim();

  const forceRefresh = req.query.refresh === '1';
  const caches = getAdminContactsCaches(pool);

  // 1. 报告引用映射（缓存）。后台刷新会超出本次请求生命周期，因此使用 pool 而非 dbClient。
  let reportMaps: ReportMaps = { byDomain: {}, byName: {}, domains: [], names: [] };
  try {
    reportMaps = await caches.reportMaps.get({ force: forceRefresh });
  } catch (err) {
    console.warn('[Admin Contacts] 读取报告元数据异常:', err);
  }

  const activeReportDomains = reportMaps.domains;
  const activeReportNames = reportMaps.names;

  // 2. 构建动态 WHERE 条件
  const whereClauses: string[] = [];
  const queryParams: any[] = [];
  let paramIndex = 1;

  // 搜索关键字处理
  if (search) {
    if (searchType === 'company') {
      whereClauses.push(`(c.company_name ILIKE $${paramIndex} OR c.clean_company_name ILIKE $${paramIndex})`);
      queryParams.push(`%${search}%`);
      paramIndex++;
    } else if (searchType === 'domain') {
      const cleanDom = search.replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0];
      whereClauses.push(`c.website_domain ILIKE $${paramIndex}`);
      queryParams.push(`%${cleanDom}%`);
      paramIndex++;
    } else if (searchType === 'email_suffix') {
      const cleanSuffix = search.startsWith('@') ? search.substring(1) : search;
      whereClauses.push(`c.email_domain ILIKE $${paramIndex}`);
      queryParams.push(`%${cleanSuffix}%`);
      paramIndex++;
    } else if (searchType === 'email') {
      whereClauses.push(`c.email ILIKE $${paramIndex}`);
      queryParams.push(`%${search}%`);
      paramIndex++;
    } else if (searchType === 'contact_name') {
      whereClauses.push(`c.contact_name ILIKE $${paramIndex}`);
      queryParams.push(`%${search}%`);
      paramIndex++;
    } else {
      // 综合搜索
      const cleanKw = search.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/^@/, '');
      whereClauses.push(`(
        c.company_name ILIKE $${paramIndex} 
        OR c.clean_company_name ILIKE $${paramIndex}
        OR c.website_domain ILIKE $${paramIndex}
        OR c.email_domain ILIKE $${paramIndex}
        OR c.email ILIKE $${paramIndex}
        OR c.contact_name ILIKE $${paramIndex}
      )`);
      queryParams.push(`%${cleanKw}%`);
      paramIndex++;
    }
  }

  // 验证状态
  if (verifyStatus && verifyStatus !== 'all') {
    if (verifyStatus === 'risky') {
      whereClauses.push(`c.verify_status IN ('risky', 'catch_all')`);
    } else {
      whereClauses.push(`c.verify_status = $${paramIndex}`);
      queryParams.push(verifyStatus);
      paramIndex++;
    }
  }

  // 引用状态筛选优化 (双轨并行: 域名匹配 OR 纯净公司名匹配)
  if (refStatus === 'referenced') {
    const refOrConditions: string[] = [];
    if (activeReportDomains.length > 0) {
      refOrConditions.push(`c.website_domain = ANY($${paramIndex})`);
      queryParams.push(activeReportDomains);
      paramIndex++;
    }
    if (activeReportNames.length > 0) {
      refOrConditions.push(`c.clean_company_name = ANY($${paramIndex})`);
      queryParams.push(activeReportNames);
      paramIndex++;
    }
    if (refOrConditions.length > 0) {
      whereClauses.push(`(${refOrConditions.join(' OR ')})`);
    } else {
      whereClauses.push('1 = 0');
    }
  } else if (refStatus === 'unreferenced') {
    const unrefAndConditions: string[] = [];
    if (activeReportDomains.length > 0) {
      unrefAndConditions.push(`(c.website_domain IS NULL OR NOT (c.website_domain = ANY($${paramIndex})))`);
      queryParams.push(activeReportDomains);
      paramIndex++;
    }
    if (activeReportNames.length > 0) {
      unrefAndConditions.push(`(c.clean_company_name IS NULL OR NOT (c.clean_company_name = ANY($${paramIndex})))`);
      queryParams.push(activeReportNames);
      paramIndex++;
    }
    if (unrefAndConditions.length > 0) {
      whereClauses.push(`(${unrefAndConditions.join(' AND ')})`);
    }
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  try {
    // 3. 统计总数 (毫秒级响应)
    const countSql = `SELECT COUNT(*)::int AS total FROM crm_contacts c ${whereSql}`;
    const countRes = await dbClient.query(countSql, queryParams);
    const total = countRes.rows[0]?.total || 0;

    // 4. 全局概览数据（缓存 5 分钟，与筛选条件无关）
    const globalStats: ContactStats = await caches.stats.get({ force: forceRefresh });

    // 5. 分页查询单页 20 条数据 (耗时 < 5ms)
    const listSql = `
      SELECT 
        c.id,
        c.email,
        c.company_name,
        c.clean_company_name,
        c.website,
        c.website_domain,
        c.email_domain,
        c.contact_name,
        c.job_title,
        c.phone,
        c.fax,
        c.address,
        c.zip_code,
        c.country,
        c.industry,
        c.products,
        c.verify_status,
        c.last_verified_at,
        c.verify_provider,
        c.gender,
        c.birthday,
        c.department,
        c.social_linkedin,
        c.social_whatsapp,
        c.notes,
        c.source_session,
        c.created_at,
        c.updated_at
      FROM crm_contacts c
      ${whereSql}
      ORDER BY c.id ASC
      LIMIT $${paramIndex} OFFSET $${paramIndex + 1}
    `;

    queryParams.push(pageSize, offset);
    const listRes = await dbClient.query(listSql, queryParams);

    // 6. 在内存中组装报告匹配情况（先域名后纯净公司名）
    const items = listRes.rows.map(row => {
      const matched = matchReportsForContact(reportMaps, row);

      return {
        ...row,
        is_referenced: matched.length > 0,
        matched_reports: matched,
      };
    });

    return res.status(200).json({
      success: true,
      data: items,
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.ceil(total / pageSize),
      },
      stats: globalStats,
    });
  } catch (error: any) {
    console.error('[Admin Contacts API Error]:', error);
    return res.status(500).json({ error: error.message || '查询联系人列表失败' });
  }
}

export default withDb(contactsHandler);
