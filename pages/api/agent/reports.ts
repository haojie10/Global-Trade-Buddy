import { NextApiRequest, NextApiResponse } from 'next';
import { PoolClient } from 'pg';
import { withDb } from '../../../lib/api-handler';
import { getSession } from '../../../lib/auth';

const AGENT_API_KEY = process.env.AGENT_API_KEY || 'automation_agent_secret';

function getSearchVariants(name: string): string[] {
  const raw = name.trim();
  const variants = new Set<string>();
  if (raw) variants.add(raw);

  // 剥离常见法律后缀与通用停用词
  const cleaned = raw
    .replace(/\b(AG|GmbH|LLC|Inc\.?|Ltd\.?|Corp\.?|PLC|SA|SAS|BV|SE|Co\.,\s*Ltd\.?|S\.p\.A\.|Pty\s*Ltd|Co\.?|Sp\.\s*z\s*o\.\s*o\.)\b/gi, '')
    .replace(/\b(International|Global|Group|Holdings|Holding|Trading|Wholesale|Retail|Distribution|Industries|Enterprise)\b/gi, '')
    .replace(/['’`\"“”]/g, '')
    .replace(/[\(\)\[\]（）\-—_,\.&+/\\:]/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');

  if (cleaned && cleaned.length >= 2) {
    variants.add(cleaned);
    const words = cleaned.split(' ').filter(Boolean);
    if (words.length > 1) {
      // 复合词用通配符连接，如 "ISA%Traesko"，可跨越中划线、空格等
      variants.add(words.join('%'));
      // 仅当单个单词长度 >= 4 时才加入独立单字搜索（彻底避免 ISA, CO, THE 等超短词泛匹配泛滥冲垮结果）
      words.forEach(w => {
        if (w.length >= 4) variants.add(w);
      });
    } else if (words.length === 1 && words[0].length >= 2) {
      variants.add(words[0]);
    }
  }
  return Array.from(variants);
}

function extractMetaFromHtml(html: string | null | undefined, name: string): string | null {
  if (!html) return null;
  const match = html.match(new RegExp(`<meta[^>]*?name=["']${name}["'][^>]*?content=["']([^"']*)["']`, 'i'))
    || html.match(new RegExp(`<meta[^>]*?content=["']([^"']*)["'][^>]*?name=["']${name}["']`, 'i'));
  return match && match[1] ? match[1].trim() : null;
}

async function agentReportsHandler(req: NextApiRequest, res: NextApiResponse, dbClient: PoolClient) {
  // 1. 安全校验：允许合法 Agent API Key 或已登录管理员/用户
  const apiKeyHeader = req.headers['x-agent-api-key'] || req.headers['authorization']?.replace('Bearer ', '');
  const apiKeyQuery = req.query.apiKey as string;
  const isKeyValid = (apiKeyHeader === AGENT_API_KEY) || (apiKeyQuery === AGENT_API_KEY);

  if (!isKeyValid) {
    const session = getSession(req);
    if (!session) {
      return res.status(401).json({ error: '未经授权的访问，请提供有效的 Agent API Key 或登录凭证' });
    }
  }

  const {
    company,
    product,
    region,
    search,
    category,
    all,
    page = '1',
    pageSize = '50'
  } = req.query;

  const baseUrl = process.env.SITE_URL || 'https://marketgraphic.cn';

  // 场景 1: 企业研报专属查重 (通过主体公司名或别名)
  if (company && typeof company === 'string') {
    const companyQuery = company.trim();
    const variants = getSearchVariants(companyQuery);
    const searchPatterns = variants.map(v => `%${v}%`);

    // 构建清洗后主体名称的核心模糊匹配串（如 %ISA%Traesko%），用于结果优先级精准重排序
    const cleanedRaw = companyQuery
      .replace(/\b(AG|GmbH|LLC|Inc\.?|Ltd\.?|Corp\.?|PLC|SA|SAS|BV|SE|Co\.,\s*Ltd\.?|S\.p\.A\.|Pty\s*Ltd|Co\.?|Sp\.\s*z\s*o\.\s*o\.)\b/gi, '')
      .replace(/[\(\)\[\]（）\-—_,\.&+/\\:]/g, ' ')
      .trim()
      .replace(/\s+/g, '%');
    const exactPattern = cleanedRaw ? `%${cleanedRaw}%` : `%${companyQuery}%`;
    
    // 匹配主体公司实体与报告（使用子查询去重，严格限定 category = 'customer'，防止品类报告被误查重）
    const companyRes = await dbClient.query(`
      SELECT r.id, r.title, r.category, r.market_region, r.created_at, e.canonical_name AS primary_company,
             (
               SELECT STRING_AGG(ind.name, ', ') 
               FROM report_industries ri 
               JOIN industries ind ON ri.industry_id = ind.id 
               WHERE ri.report_id = r.id
             ) AS industry_names,
             SUBSTRING(r.content_html, 1, 3000) AS head_html
      FROM reports r
      JOIN report_entities re ON r.id = re.report_id AND re.role = 'primary'
      JOIN entities e ON re.entity_id = e.id
      WHERE r.category = 'customer' AND r.id IN (
        SELECT DISTINCT r2.id
        FROM reports r2
        JOIN report_entities re2 ON r2.id = re2.report_id AND re2.role = 'primary'
        JOIN entities e2 ON re2.entity_id = e2.id
        LEFT JOIN entity_aliases ea2 ON e2.id = ea2.entity_id
        WHERE r2.category = 'customer' AND (
          e2.canonical_name ILIKE ANY($1) 
          OR ea2.alias_name ILIKE ANY($1) 
          OR r2.title ILIKE ANY($1)
        )
      )
      ORDER BY (
        CASE
          WHEN e.canonical_name ILIKE $2 THEN 0
          WHEN r.title ILIKE $2 THEN 1
          WHEN e.canonical_name ILIKE ANY($1) THEN 2
          ELSE 3
        END
      ) ASC, r.created_at DESC
      LIMIT 50
    `, [searchPatterns, exactPattern]);

    if (companyRes.rows.length > 0) {
      return res.status(200).json({
        exists: true,
        count: companyRes.rows.length,
        matched: companyRes.rows.map(r => ({
          id: r.id,
          title: r.title,
          category: r.category,
          market_region: r.market_region,
          primary_company: r.primary_company,
          website: extractMetaFromHtml(r.head_html, 'company_website'),
          products: r.industry_names || extractMetaFromHtml(r.head_html, 'products') || null,
          created_at: new Date(r.created_at).toLocaleDateString('zh-CN'),
          url: `${baseUrl}/reports/${r.id}`
        }))
      });
    }

    return res.status(200).json({
      exists: false,
      count: 0,
      matched: []
    });
  }

  // 场景 2: 品类/产品研报查重 (通过产品词 + 区域/国家)
  if (product && typeof product === 'string') {
    const prodQuery = product.trim();
    const regQuery = typeof region === 'string' ? region.trim() : '';

    const whereClauses = ['(r.title ILIKE $1 OR r.category = \'product\')'];
    const queryParams: any[] = [`%${prodQuery}%`];

    if (regQuery) {
      whereClauses.push(`(r.market_region ILIKE $2 OR r.title ILIKE $2)`);
      queryParams.push(`%${regQuery}%`);
    }

    const prodRes = await dbClient.query(`
      SELECT r.id, r.title, r.category, r.market_region, r.created_at
      FROM reports r
      WHERE ${whereClauses.join(' AND ')}
      ORDER BY r.created_at DESC
      LIMIT 5
    `, queryParams);

    if (prodRes.rows.length > 0) {
      return res.status(200).json({
        exists: true,
        count: prodRes.rows.length,
        matched: prodRes.rows.map(r => ({
          id: r.id,
          title: r.title,
          category: r.category,
          market_region: r.market_region,
          created_at: new Date(r.created_at).toLocaleDateString('zh-CN'),
          url: `${baseUrl}/reports/${r.id}`
        }))
      });
    }

    return res.status(200).json({
      exists: false,
      count: 0,
      matched: []
    });
  }

  // 场景 3: 通用关键词模糊搜索
  if (search && typeof search === 'string') {
    const sQuery = search.trim();
    const searchRes = await dbClient.query(`
      SELECT r.id, r.title, r.category, r.market_region, r.created_at
      FROM reports r
      WHERE r.title ILIKE $1 OR r.market_region ILIKE $1
      ORDER BY r.created_at DESC
      LIMIT 10
    `, [`%${sQuery}%`]);

    return res.status(200).json({
      exists: searchRes.rows.length > 0,
      count: searchRes.rows.length,
      matched: searchRes.rows.map(r => ({
        id: r.id,
        title: r.title,
        category: r.category,
        market_region: r.market_region,
        created_at: new Date(r.created_at).toLocaleDateString('zh-CN'),
        url: `${baseUrl}/reports/${r.id}`
      }))
    });
  }

  // 场景 4: 获取平台全部/分页报告摘要清单 (极低 Token 消耗)
  const isAll = all === 'true' || all === '1';
  const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
  const sizeNum = isAll ? 500 : Math.min(200, Math.max(1, parseInt(pageSize as string, 10) || 50));
  const offset = (pageNum - 1) * sizeNum;

  const hasCategory = Boolean(category && category !== 'All');
  const queryParams: any[] = [];
  let whereCategory = '';

  if (hasCategory) {
    queryParams.push(category);
    whereCategory = `WHERE r.category = $${queryParams.length}`;
  }

  const countRes = await dbClient.query(
    `SELECT COUNT(*)::int AS total FROM reports r ${whereCategory}`,
    hasCategory ? [category] : []
  );
  const total = countRes.rows[0]?.total || 0;

  let paginationClause = '';
  if (!isAll) {
    queryParams.push(sizeNum);
    const limitIdx = queryParams.length;
    queryParams.push(offset);
    const offsetIdx = queryParams.length;
    paginationClause = `LIMIT $${limitIdx} OFFSET $${offsetIdx}`;
  }

  const listQuery = `
    WITH base_reports AS (
      SELECT r.id, r.title, r.category, r.market_region, r.created_at,
             SUBSTRING(r.content_html, 1, 3000) AS head_html
      FROM reports r
      ${whereCategory}
      ORDER BY r.created_at DESC
      ${paginationClause}
    )
    SELECT b.id, b.title, b.category, b.market_region, b.created_at, b.head_html,
           e.canonical_name AS primary_company,
           ARRAY_REMOVE(ARRAY_AGG(DISTINCT ea.alias_name), NULL) AS aliases,
           (
             SELECT STRING_AGG(ind.name, ', ') 
             FROM report_industries ri 
             JOIN industries ind ON ri.industry_id = ind.id 
             WHERE ri.report_id = b.id
           ) AS industry_names
    FROM base_reports b
    LEFT JOIN report_entities re ON b.id = re.report_id AND re.role = 'primary'
    LEFT JOIN entities e ON re.entity_id = e.id
    LEFT JOIN entity_aliases ea ON e.id = ea.entity_id
    GROUP BY b.id, b.title, b.category, b.market_region, b.created_at, b.head_html, e.canonical_name
    ORDER BY b.created_at DESC
  `;

  const listRes = await dbClient.query(listQuery, queryParams);

  return res.status(200).json({
    total,
    page: pageNum,
    pageSize: sizeNum,
    reports: listRes.rows.map(r => ({
      id: r.id,
      title: r.title,
      category: r.category,
      market_region: r.market_region,
      primary_company: r.primary_company || null,
      aliases: r.aliases || [],
      website: extractMetaFromHtml(r.head_html, 'company_website'),
      products: r.industry_names || extractMetaFromHtml(r.head_html, 'products') || null,
      created_at: new Date(r.created_at).toLocaleDateString('zh-CN'),
      url: `${baseUrl}/reports/${r.id}`
    }))
  });
}

export default withDb(agentReportsHandler, {
  methods: ['GET']
});
