import { PoolClient } from 'pg';
import { runDehydration, extractAndNormalizeEntities, parseMetadata } from './entity-extractor';
import { getStandardCategory } from './category-mapper';
import { uploadImage, cleanOrphanedImages } from './storage';
import { filterCountriesOnly } from './country-helpers';
import { computeRelationsForReport, ReportEntityItem } from './relation-calculator';
import {
  discoverAndQueueCompetitors,
  matchRelatedEntitiesForLinking,
  cleanCompanyName,
  type MatchedCompetitorReport,
} from './competitor-discoverer';
import { injectMissingCompetitorLinks } from './entity-matcher';

export interface PublishReportInput {
  title: string;
  summary?: string;
  contentHtml: string;
  target_report_id?: string;
  targetReportId?: string;
}

export interface PostPublishSideEffects {
  newReportId: string;
  finalCategory: string;
  metaCompetitors: string;
  metaSuppliers?: string;
  metaSisterParents?: string;
  metaCompanyName: string;
  metaCompanyWebsite: string;
  primaryEntName: string;
  title: string;
  finalMarketRegion: string;
  oldContentHtmlForUpdate: string | null;
  cleanHtml: string;
}

export interface PostPublishSideEffectsResult {
  matchedCompetitors: MatchedCompetitorReport[];
  queuedCompetitors: string[];
  skippedCompetitors: string[];
  backfilledLinksCount: number;
}

export interface PublishReportResult {
  id: string;
  ignoredCategories: string[];
  sideEffects: PostPublishSideEffects;
}

/**
 * 从 HTML meta 标签中提取指定 name 的 content（支持顺逆序属性与多行）。
 */
export function extractMetaTag(html: string, name: string): string {
  const match = html.match(new RegExp(`<meta[^>]*?name=["']${name}["'][^>]*?content=(["'])([\\s\\S]*?)\\1`, 'i'));
  if (match) return match[2].trim();
  const matchRev = html.match(new RegExp(`<meta[^>]*?content=(["'])([\\s\\S]*?)\\1[^>]*?name=["']${name}["']`, 'i'));
  if (matchRev) return matchRev[2].trim();
  return '';
}

/**
 * 在已有数据库事务中执行报告图片脱水、实体归一化、去重写入及知识图谱计算。
 * 调用方需在事务 COMMIT 后调用 runPostPublishSideEffects。
 */
export async function publishReportInTx(
  dbClient: PoolClient,
  input: PublishReportInput
): Promise<PublishReportResult> {
  const { title, summary, contentHtml } = input;
  const ignoredCategories: string[] = [];

  const { cleanHtml } = await runDehydration(contentHtml, uploadImage);
  const meta = parseMetadata(contentHtml);

  const metaCompanyName = extractMetaTag(contentHtml, 'company_name');
  const metaCompanyAliases = extractMetaTag(contentHtml, 'company_aliases');
  const metaCompanyWebsite = extractMetaTag(contentHtml, 'company_website');
  const metaCompetitors = extractMetaTag(contentHtml, 'competitors');
  const metaSuppliers = extractMetaTag(contentHtml, 'suppliers');
  const metaCustomers = extractMetaTag(contentHtml, 'customers');
  const metaSisterParents = extractMetaTag(contentHtml, 'sister_parents');
  const metaProducts = extractMetaTag(contentHtml, 'products');
  const metaRegions = extractMetaTag(contentHtml, 'regions');
  const metaChannels = extractMetaTag(contentHtml, 'channels');
  const metaSummary = extractMetaTag(contentHtml, 'summary');
  const metaCategory = extractMetaTag(contentHtml, 'category');
  const metaTargetReportId = extractMetaTag(contentHtml, 'target_report_id');
  const explicitTargetId = (input.target_report_id || input.targetReportId || metaTargetReportId || '').trim();

  const cleanEntityTag = (tag: string) => {
    if (!tag) return '';
    const namePart = tag.split('|')[0].trim();
    return cleanCompanyName(namePart);
  };

  const aliasesList = metaCompanyAliases
    ? metaCompanyAliases.split(/,|，|\/|\||;|；|\n/).map(cleanCompanyName).filter(Boolean)
    : [];

  const manualTags = {
    companies: metaCompanyName ? [cleanCompanyName(metaCompanyName)] : [],
    companyAliases: aliasesList,
    companyWebsite: metaCompanyWebsite || undefined,
    competitors: metaCompetitors ? metaCompetitors.split(/,|，/).map(cleanEntityTag).filter(Boolean) : [],
    suppliers: metaSuppliers ? metaSuppliers.split(/,|，/).map(cleanEntityTag).filter(Boolean) : [],
    customers: metaCustomers ? metaCustomers.split(/,|，/).map(cleanEntityTag).filter(Boolean) : [],
    sisters: metaSisterParents ? metaSisterParents.split(/,|，/).map(cleanEntityTag).filter(Boolean) : [],
    products: metaProducts ? metaProducts.split(/,|，/).map(s => s.trim()).filter(Boolean) : [],
    regions: metaRegions ? metaRegions.split(/,|，/).map(s => s.trim()).filter(Boolean) : [],
    channels: metaChannels ? metaChannels.split(/,|，/).map(cleanEntityTag).filter(Boolean) : [],
  };

  const finalCategory = metaCategory || 'customer';
  const finalSummary = metaSummary || summary || '';

  let regionsList: string[] = [];
  if (manualTags.regions && manualTags.regions.length > 0) {
    regionsList = [...manualTags.regions];
  }
  if (meta.market_region && meta.market_region !== '全球') {
    regionsList.push(meta.market_region);
  }
  const cleanCountriesList = filterCountriesOnly(regionsList);
  const finalMarketRegion = cleanCountriesList.length > 0
    ? cleanCountriesList.join(', ')
    : (regionsList.length > 0 ? regionsList.join(', ') : '全球');

  const resolvedEntities = await extractAndNormalizeEntities(
    contentHtml,
    meta.title || title,
    dbClient,
    manualTags,
    meta.primary_subject,
    finalCategory
  );

  const primaryEnt = resolvedEntities.find(e => e.role === 'primary');
  const primaryEntityId = primaryEnt ? primaryEnt.id : null;

  const autoCountries = finalMarketRegion.split(',').map(s => s.trim()).filter(Boolean);
  const mappedCountries = autoCountries.map(ctyName => {
    let lookupName = ctyName;
    if (ctyName.toLowerCase() === 'germany') lookupName = '德国';
    if (ctyName.toLowerCase() === 'austria') lookupName = '奥地利';
    if (ctyName.toLowerCase() === 'usa' || ctyName.toLowerCase() === 'united states') lookupName = '美国';
    if (ctyName.toLowerCase() === 'uk' || ctyName.toLowerCase() === 'united kingdom') lookupName = '英国';
    if (ctyName.toLowerCase() === 'france') lookupName = '法国';
    return lookupName;
  });

  let existingReport;

  if (explicitTargetId) {
    const explicitRes = await dbClient.query('SELECT id, category, title FROM reports WHERE id = $1', [explicitTargetId]);
    if (explicitRes.rows.length > 0) {
      const targetCategory = explicitRes.rows[0].category;
      if (targetCategory && targetCategory !== finalCategory) {
        console.warn(
          `[Security Guard] 拒绝跨分类覆盖！目标报告 (ID: ${explicitTargetId}) 类型为 "${targetCategory}"，而待发布报告类型为 "${finalCategory}"。已自动阻止覆盖并降级为安全新建，保护原报告资产！`
        );
      } else {
        existingReport = explicitRes;
      }
    }
  }

  if (!existingReport || existingReport.rows.length === 0) {
    if (finalCategory === 'customer' && primaryEntityId) {
      if (mappedCountries.length > 0) {
        existingReport = await dbClient.query(
          `SELECT r.id 
           FROM reports r
           JOIN report_countries rc ON r.id = rc.report_id
           JOIN countries c ON rc.country_id = c.id
           WHERE r.category = 'customer' 
             AND r.primary_entity_id = $1 
             AND c.name = ANY($2::text[])
           ORDER BY r.created_at ASC 
           LIMIT 1`,
          [primaryEntityId, mappedCountries]
        );
      }
      if (!existingReport || existingReport.rows.length === 0) {
        existingReport = await dbClient.query(
          'SELECT id FROM reports WHERE category = $1 AND primary_entity_id = $2 ORDER BY created_at ASC LIMIT 1',
          ['customer', primaryEntityId]
        );
      }
    }
  }

  if (!existingReport || existingReport.rows.length === 0) {
    const allPossibleNames = [metaCompanyName, ...aliasesList].filter(Boolean);
    if (allPossibleNames.length > 0 && finalCategory === 'customer') {
      existingReport = await dbClient.query(
        `SELECT r.id
         FROM reports r
         JOIN report_entities re ON r.id = re.report_id AND re.role = 'primary'
         JOIN entities e ON re.entity_id = e.id
         LEFT JOIN entity_aliases ea ON e.id = ea.entity_id
         WHERE r.category = 'customer' AND (e.canonical_name = ANY($1::text[]) OR ea.alias_name = ANY($1::text[]))
         ORDER BY r.created_at ASC
         LIMIT 1`,
        [allPossibleNames]
      );
    }
  }

  if (!existingReport || existingReport.rows.length === 0) {
    existingReport = await dbClient.query(
      'SELECT id FROM reports WHERE title = $1 AND category = $2 ORDER BY created_at ASC LIMIT 1',
      [meta.title || title, finalCategory]
    );
  }

  let newReportId: string;
  let oldContentHtmlForUpdate: string | null = null;
  if (existingReport.rows.length > 0) {
    newReportId = existingReport.rows[0].id;
    const oldContentRes = await dbClient.query(
      'SELECT content_html FROM reports WHERE id = $1',
      [newReportId]
    );
    oldContentHtmlForUpdate = oldContentRes.rows[0]?.content_html || null;
    await dbClient.query(
      `UPDATE reports 
       SET title = $1, category = $2, market_region = $3, summary = $4, content_html = $5, primary_entity_id = $6, created_at = NOW()
       WHERE id = $7`,
      [meta.title || title, finalCategory, finalMarketRegion, finalSummary, cleanHtml, primaryEntityId, newReportId]
    );

    if (finalCategory === 'customer' && primaryEntityId) {
      const dupRes = await dbClient.query(
        'SELECT id FROM reports WHERE category = $1 AND primary_entity_id = $2 AND id != $3',
        ['customer', primaryEntityId, newReportId]
      );
      for (const dupRow of dupRes.rows) {
        const dupId = dupRow.id;
        await dbClient.query('DELETE FROM report_entities WHERE report_id = $1', [dupId]);
        await dbClient.query('DELETE FROM report_industries WHERE report_id = $1', [dupId]);
        await dbClient.query('DELETE FROM report_countries WHERE report_id = $1', [dupId]);
        await dbClient.query('DELETE FROM relations WHERE report_id_a = $1 OR report_id_b = $1', [dupId]);
        await dbClient.query('DELETE FROM reports WHERE id = $1', [dupId]);
        console.log(`Auto healed and removed history redundant report: ${dupId}`);
      }
    }
  } else {
    const insertReportRes = await dbClient.query(
      `INSERT INTO reports (title, category, market_region, summary, content_html, primary_entity_id)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [meta.title || title, finalCategory, finalMarketRegion, finalSummary, cleanHtml, primaryEntityId]
    );
    newReportId = insertReportRes.rows[0].id;
  }

  if (primaryEntityId) {
    await dbClient.query('DELETE FROM entity_aliases WHERE entity_id = $1', [primaryEntityId]);
    for (const alias of aliasesList) {
      await dbClient.query(
        `INSERT INTO entity_aliases (entity_id, alias_name)
         VALUES ($1, $2)
         ON CONFLICT (alias_name) DO UPDATE SET entity_id = EXCLUDED.entity_id`,
        [primaryEntityId, alias]
      );
    }

    await dbClient.query(
      'DELETE FROM report_entity_aliases WHERE report_id = $1 AND entity_id = $2',
      [newReportId, primaryEntityId]
    );
    for (const alias of aliasesList) {
      await dbClient.query(
        `INSERT INTO report_entity_aliases (report_id, entity_id, alias_name)
         VALUES ($1, $2, $3)
         ON CONFLICT (report_id, entity_id, alias_name) DO NOTHING`,
        [newReportId, primaryEntityId, alias]
      );
    }
  }

  await dbClient.query('DELETE FROM report_industries WHERE report_id = $1', [newReportId]);
  let autoIndustries: string[] = [];
  if (manualTags.products && manualTags.products.length > 0) {
    autoIndustries = [...manualTags.products];
  }
  const mappedNames: string[] = [];
  for (const indName of autoIndustries) {
    const mapped = getStandardCategory(indName);
    if (mapped) {
      if (!mappedNames.includes(mapped)) {
        mappedNames.push(mapped);
      }
    } else {
      ignoredCategories.push(indName);
    }
  }
  if (mappedNames.length > 0) {
    const indIdsRes = await dbClient.query(
      `INSERT INTO industries (name)
       SELECT unnest($1::text[])
       ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [mappedNames]
    );
    const industryPlaceholders: string[] = [];
    const industryParams: any[] = [];
    indIdsRes.rows.forEach((r: any, idx: number) => {
      industryPlaceholders.push(`($${idx * 2 + 1}::uuid, $${idx * 2 + 2}::uuid)`);
      industryParams.push(newReportId, r.id);
    });
    await dbClient.query(
      `INSERT INTO report_industries (report_id, industry_id)
       VALUES ${industryPlaceholders.join(',')} ON CONFLICT DO NOTHING`,
      industryParams
    );
  }

  await dbClient.query('DELETE FROM report_countries WHERE report_id = $1', [newReportId]);
  if (mappedCountries.length > 0) {
    const ctyRes = await dbClient.query('SELECT id FROM countries WHERE name = ANY($1)', [mappedCountries]);
    if (ctyRes.rows.length > 0) {
      const countryPlaceholders: string[] = [];
      const countryParams: any[] = [];
      ctyRes.rows.forEach((r: any, idx: number) => {
        countryPlaceholders.push(`($${idx * 2 + 1}::uuid, $${idx * 2 + 2}::uuid)`);
        countryParams.push(newReportId, r.id);
      });
      await dbClient.query(
        `INSERT INTO report_countries (report_id, country_id)
         VALUES ${countryPlaceholders.join(',')} ON CONFLICT DO NOTHING`,
        countryParams
      );
    }
  }

  await dbClient.query('DELETE FROM report_entities WHERE report_id = $1', [newReportId]);
  if (resolvedEntities.length > 0) {
    const selectParts: string[] = [];
    const queryParams: any[] = [newReportId];
    let paramIndex = 2;
    for (const ent of resolvedEntities) {
      selectParts.push(`($1::uuid, $${paramIndex}::uuid, $${paramIndex + 1}::varchar)`);
      queryParams.push(ent.id, ent.role);
      paramIndex += 2;
    }
    await dbClient.query(
      `INSERT INTO report_entities (report_id, entity_id, role) 
       VALUES ${selectParts.join(',')} 
       ON CONFLICT (report_id, entity_id) DO UPDATE SET role = EXCLUDED.role`,
      queryParams
    );
  }

  if (manualTags.products && manualTags.products.length > 0 && manualTags.products.length === 1) {
    const companyNames: string[] = [];
    if (manualTags.companies && manualTags.companies.length > 0) {
      companyNames.push(manualTags.companies[0]);
    }
    const otherCompanies = [
      ...manualTags.competitors,
      ...manualTags.suppliers,
      ...manualTags.customers,
      ...manualTags.sisters,
    ];
    const allCompanyNames = Array.from(new Set([...companyNames, ...otherCompanies]));

    if (allCompanyNames.length > 1) {
      const compRes = await dbClient.query(
        `SELECT id FROM entities WHERE canonical_name = ANY($1) AND entity_type = 'company'`,
        [allCompanyNames]
      );
      const compIds = compRes.rows.map((r: any) => r.id);
      const relationValues: string[] = [];
      const queryParams: any[] = [finalMarketRegion || null];
      let paramIndex = 2;
      for (let i = 0; i < compIds.length; i++) {
        for (let j = i + 1; j < compIds.length; j++) {
          relationValues.push(`($${paramIndex}::uuid, $${paramIndex + 1}::uuid, 'competitor', $1::varchar)`);
          queryParams.push(compIds[i], compIds[j]);
          paramIndex += 2;
        }
      }
      if (relationValues.length > 0) {
        await dbClient.query(
          `INSERT INTO entity_relations (entity_id_a, entity_id_b, relation_type, market_region)
           VALUES ${relationValues.join(',')}
           ON CONFLICT (entity_id_a, entity_id_b, relation_type, market_region) DO NOTHING`,
          queryParams
        );
      }
    }
  }

  const currentEntMap = new Map<string, ReportEntityItem>();
  for (const ent of resolvedEntities) {
    currentEntMap.set(ent.id, { role: ent.role, canonical_name: ent.canonical_name });
  }

  const primaryEntName = primaryEnt ? primaryEnt.canonical_name.toLowerCase().trim() : '';
  await computeRelationsForReport(
    newReportId,
    finalCategory,
    finalMarketRegion || '全球',
    currentEntMap,
    primaryEntName,
    primaryEntityId,
    dbClient
  );

  return {
    id: newReportId,
    ignoredCategories,
    sideEffects: {
      newReportId,
      finalCategory,
      metaCompetitors,
      metaSuppliers,
      metaSisterParents,
      metaCompanyName,
      metaCompanyWebsite,
      primaryEntName,
      title,
      finalMarketRegion,
      oldContentHtmlForUpdate,
      cleanHtml,
    },
  };
}

/**
 * 事务提交后执行：竞品三要素消歧与裂变、缺失超链接兜底替换、以及更新前孤儿图片清理（全部独立异常隔离）。
 */
export async function runPostPublishSideEffects(
  dbClient: PoolClient,
  sideEffects: PostPublishSideEffects
): Promise<PostPublishSideEffectsResult> {
  const {
    newReportId,
    finalCategory,
    metaCompetitors,
    metaSuppliers,
    metaSisterParents,
    metaCompanyName,
    metaCompanyWebsite,
    primaryEntName,
    title,
    finalMarketRegion,
    oldContentHtmlForUpdate,
    cleanHtml,
  } = sideEffects;

  const summary: PostPublishSideEffectsResult = {
    matchedCompetitors: [],
    queuedCompetitors: [],
    skippedCompetitors: [],
    backfilledLinksCount: 0,
  };

  if (finalCategory === 'customer' && (metaCompetitors || metaSuppliers || metaSisterParents)) {
    try {
      const sourceComp = metaCompanyName || primaryEntName || title;
      const allMatched: MatchedCompetitorReport[] = [];

      if (metaCompetitors) {
        const discovery = await discoverAndQueueCompetitors(
          dbClient,
          metaCompetitors,
          sourceComp,
          newReportId,
          finalMarketRegion || '全球',
          '竞品裂变发现',
          metaCompanyWebsite || undefined
        );

        summary.queuedCompetitors = discovery.added;
        summary.skippedCompetitors = discovery.skipped;
        allMatched.push(...discovery.matched);
      }

      if (metaSuppliers || metaSisterParents) {
        const relatedMatched = await matchRelatedEntitiesForLinking(
          dbClient,
          [
            { raw: metaSuppliers || '', role: 'supplier' },
            { raw: metaSisterParents || '', role: 'sister_parent' },
          ],
          sourceComp,
          newReportId,
          metaCompanyWebsite || undefined
        );
        const existingReportIds = new Set(allMatched.map(m => m.reportId));
        for (const item of relatedMatched) {
          if (!existingReportIds.has(item.reportId)) {
            existingReportIds.add(item.reportId);
            allMatched.push(item);
          }
        }
      }

      summary.matchedCompetitors = allMatched;

      // 后端超链接兜底：若竞品/供应商/母公司/姐妹公司已命中既有报告但正文尚未形成超链接，自动补注并更新报告正文
      if (allMatched.length > 0 && cleanHtml) {
        const backfill = injectMissingCompetitorLinks(
          cleanHtml,
          allMatched.map(m => ({
            competitor: m.competitor,
            rawCompetitor: m.rawCompetitor,
            reportId: m.reportId,
            reportTitle: m.reportTitle,
            reportUrl: m.reportUrl,
            preferCompetitorSection: m.relationRole !== 'supplier' && m.relationRole !== 'sister_parent',
          }))
        );

        if (backfill.totalInjected > 0) {
          await dbClient.query(
            'UPDATE reports SET content_html = $1 WHERE id = $2',
            [backfill.html, newReportId]
          );
          const injectedSet = new Set(backfill.injectedReportIds);
          summary.matchedCompetitors = allMatched.map(m => ({
            ...m,
            linkInjected: injectedSet.has(m.reportId),
          }));
          summary.backfilledLinksCount = backfill.totalInjected;
          console.log(
            `[Competitor Link Backfill] 为报告 ${newReportId} 自动补注 ${backfill.totalInjected} 处关联企业超链接 (${backfill.injectedReportIds.join(', ')})`
          );
        }
      }
    } catch (discErr: any) {
      console.error('[WARN] publish: 竞品/关联企业自动发现与补链异常 (已安全隔离):', discErr.message);
    }
  }

  if (oldContentHtmlForUpdate !== null) {
    cleanOrphanedImages(oldContentHtmlForUpdate, cleanHtml).catch((err: any) => {
      console.error('[WARN] publish: 孤儿图片清理失败:', err.message);
    });
  }

  return summary;
}
