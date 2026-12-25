import { NextApiRequest, NextApiResponse } from 'next';
import { PoolClient } from 'pg';
import { withDb } from '../../../lib/api-handler';
import { requireAgentRole } from '../../../lib/agent-auth';
import { runDehydration, extractAndNormalizeEntities } from '../../../lib/entity-extractor';
import { getStandardCategory } from '../../../lib/category-mapper';
import { uploadImage } from '../../../lib/storage';
import { extractMetaTag, publishReportInTx, runPostPublishSideEffects } from '../../../lib/report-publisher';

const MAX_PENDING_SUBMISSIONS = 100;

async function publishHandler(req: NextApiRequest, res: NextApiResponse, dbClient: PoolClient) {
  const role = requireAgentRole(req, res, ['master', 'contributor']);
  if (!role) return;

  const { type, title, summary, contentHtml, region, country, industry, industries, tags, submitter } = req.body;

  if (!title || !contentHtml) {
    return res.status(400).json({ error: 'Missing title or contentHtml' });
  }

  // 投稿 Key 分流：仅允许提交 report 到待审核队列，严禁直写 reports 或发布新闻
  if (role === 'contributor') {
    if (type !== 'report') {
      return res.status(403).json({ error: 'Forbidden: 投稿密钥仅允许提交调研报告 (type=report)' });
    }

    const countRes = await dbClient.query(
      `SELECT COUNT(*)::int AS cnt FROM report_submissions WHERE status = 'pending'`
    );
    if ((countRes.rows[0]?.cnt ?? 0) >= MAX_PENDING_SUBMISSIONS) {
      return res.status(429).json({
        error: '待审核队列已达上限（100 条），请联系管理员审核清理后再提交',
      });
    }

    const metaCategory = extractMetaTag(contentHtml, 'category') || 'customer';
    const metaCompanyName = extractMetaTag(contentHtml, 'company_name') || null;
    const metaSummary = extractMetaTag(contentHtml, 'summary') || summary || '';
    const cleanSubmitter = typeof submitter === 'string' && submitter.trim()
      ? submitter.trim().slice(0, 100)
      : null;

    // 显式丢弃 target_report_id，确保投稿人无法指定覆盖任意已有报告
    const extraPayload = { region, country, industry, tags };

    const insertSubRes = await dbClient.query(
      `INSERT INTO report_submissions (title, summary, category, company_name, content_html, payload, submitter, status)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, 'pending')
       RETURNING id`,
      [
        String(title).slice(0, 255),
        metaSummary,
        metaCategory.slice(0, 50),
        metaCompanyName ? metaCompanyName.slice(0, 255) : null,
        contentHtml,
        JSON.stringify(extraPayload),
        cleanSubmitter,
      ]
    );

    return res.status(202).json({
      success: true,
      status: 'pending_review',
      submissionId: insertSubRes.rows[0].id,
      message: '报告已提交至待审核队列，管理员审核通过后上线',
    });
  }

  // 以下为主 Key（master）直发通道
  await dbClient.query('BEGIN');
  const ignoredCategories: string[] = [];

  if (type === 'report') {
    const result = await publishReportInTx(dbClient, req.body);
    await dbClient.query('COMMIT');
    const sideEffectsResult = await runPostPublishSideEffects(dbClient, result.sideEffects);
    return res.status(200).json({
      success: true,
      id: result.id,
      type: 'report',
      ignoredCategories: result.ignoredCategories,
      matched_competitors: sideEffectsResult.matchedCompetitors,
      queued_competitors: sideEffectsResult.queuedCompetitors,
      skipped_competitors: sideEffectsResult.skippedCompetitors,
      backfilled_links_count: sideEffectsResult.backfilledLinksCount,
    });
  }

  // 快讯资讯发布通道（仅主 Key）
  const { cleanHtml } = await runDehydration(contentHtml, uploadImage);

  const insertArticleRes = await dbClient.query(
    `INSERT INTO articles (title, summary, content_html, region, country, industry, source)
     VALUES ($1, $2, $3, $4, $5, $6, 'agent') RETURNING id`,
    [title, summary || '', cleanHtml, region || null, country || null, industry || null]
  );
  const newArticleId = insertArticleRes.rows[0].id;

  const resolvedEntities = await extractAndNormalizeEntities(contentHtml, title, dbClient, tags);
  for (const ent of resolvedEntities) {
    await dbClient.query(
      `INSERT INTO article_entities (article_id, entity_id, role)
       VALUES ($1, $2, $3) ON CONFLICT (article_id, entity_id) DO NOTHING`,
      [newArticleId, ent.id, ent.role]
    );
  }

  const publishedAt = new Date();
  let sourceUrl: string | null = null;
  if (contentHtml.includes('href="')) {
    try {
      sourceUrl = contentHtml.split('href="')[1].split('"')[0];
    } catch {}
  }

  const insertNewsRes = await dbClient.query(
    `INSERT INTO news (title, summary, content, source_url, status, published_at)
     VALUES ($1, $2, $3, $4, 'published', $5) RETURNING id`,
    [title, summary || '', cleanHtml, sourceUrl, publishedAt]
  );
  const newNewsId = insertNewsRes.rows[0].id;

  const industryList = Array.isArray(industries) && industries.length > 0
    ? industries
    : (industry ? [industry] : []);
  for (const indName of industryList) {
    const mappedCategory = getStandardCategory(indName);
    if (mappedCategory) {
      const indRes = await dbClient.query(
        'INSERT INTO industries (name) VALUES ($1) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id',
        [mappedCategory]
      );
      const indId = indRes.rows[0].id;
      await dbClient.query(
        'INSERT INTO news_industries (news_id, industry_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [newNewsId, indId]
      );
    } else {
      ignoredCategories.push(indName);
    }
  }

  if (country) {
    let lookupName = country;
    if (country.toLowerCase() === 'germany') lookupName = '德国';
    if (country.toLowerCase() === 'austria') lookupName = '奥地利';
    if (country.toLowerCase() === 'usa' || country.toLowerCase() === 'united states') lookupName = '美国';

    const ctyRes = await dbClient.query('SELECT id FROM countries WHERE name = $1 LIMIT 1', [lookupName]);
    if (ctyRes.rows.length > 0) {
      const ctyId = ctyRes.rows[0].id;
      await dbClient.query(
        'INSERT INTO news_countries (news_id, country_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [newNewsId, ctyId]
      );
    }
  }

  await dbClient.query('COMMIT');
  return res.status(200).json({ success: true, id: newNewsId, type: 'article', ignoredCategories });
}

export default withDb(publishHandler, { methods: ['POST'] });

export const config = {
  api: {
    bodyParser: {
      sizeLimit: '20mb',
    },
  },
};
