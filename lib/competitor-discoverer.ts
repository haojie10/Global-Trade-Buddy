import { PoolClient } from 'pg';
import {
  extractApexDomain,
  extractDomainSld,
  extractHeadMeta,
  extractNormalizedCountries,
  formatTaskCompanyNameWithCountry,
  matchCompetitorToReport,
  matchCompetitorToTask,
  normalizeEntityName,
  splitAliasesMeta,
  stripDiacritics,
  stripParentheses,
  type ReportCandidate,
  type TaskCandidate,
} from './entity-matcher';

/**
 * 清洗公司名称，去除常见法律实体后缀及首尾噪音符号（保留合法配对括号如 "ALDI (Germany)"）
 */
export function cleanCompanyName(rawName: string): string {
  if (!rawName) return '';
  let name = rawName.trim();

  // 剔除首尾引号、标点与空白
  name = name.replace(/^["'“”‘’\s\.,，。]+|["'“”‘’\s\.,，。]+$/g, '').trim();

  // 仅当整个字符串被成对外层括号包裹时才剥离外层括号（防止破坏 "ALDI (Germany)" 尾部的 ")"）
  while (
    (name.startsWith('(') && name.endsWith(')')) ||
    (name.startsWith('（') && name.endsWith('）')) ||
    (name.startsWith('[') && name.endsWith(']'))
  ) {
    const inner = name.slice(1, -1).trim();
    if (!inner || /[()（）\[\]]/.test(inner)) break;
    name = inner;
  }

  // 常见噪音词拦截
  const noiseWords = [
    '未知', '待定', '无', 'none', 'n/a', 'null', 'undefined',
    '中国供应商', '产业集群', '批发市场', '行业均值', '其他', '电商平台'
  ];
  if (noiseWords.includes(name.toLowerCase())) {
    return '';
  }

  // 去除末尾常见的法律形式后缀 (不区分大小写，支持各种缩写与点号)
  // 例: "TEDi GmbH & Co. KG" -> "TEDi", "Action B.V." -> "Action", "Feron Co., Ltd." -> "Feron"
  const legalSuffixRegex = /[\s,\-\.]+(gmbh\s*&\s*co\.?\s*kg|gmbh|co\.?,\s*ltd\.?|co\.?\s*ltd\.?|ltd\.?|inc\.?|corp\.?|corporation|b\.?v\.?|s\.?a\.?|s\.?r\.?l\.?|s\.?p\.?a\.?|plc|ag|holding|group|oy|ab|as)[\s\.]*$/i;

  const cleaned = name.replace(legalSuffixRegex, '').trim().replace(/[\s,\-\.]+$/, '');
  if (cleaned.length >= 2) {
    return cleaned;
  }

  return name;
}

export interface CompetitorInput {
  name: string;
  /** 清洗前的原始竞品展示名（用于正文超链接匹配） */
  rawName?: string;
  country?: string;
  website?: string;
  /** 公司简介/业态标签，如"便利店"、"照明公司" */
  description?: string;
}

export interface MatchedCompetitorReport {
  competitor: string;
  rawCompetitor: string;
  country?: string;
  website?: string;
  reportId: string;
  reportTitle: string;
  reportUrl: string;
  matchTier: 1 | 2 | 3;
  matchReason: string;
  relationRole?: 'competitor' | 'supplier' | 'sister_parent';
  linkInjected?: boolean;
}

export interface CompetitorDiscoveryResult {
  added: string[];
  skipped: string[];
  matched: MatchedCompetitorReport[];
}

function getDefaultSingleCountry(defaultCountry: string): string {
  if (!defaultCountry) return '全球';
  const first = defaultCountry.split(/[,，]/).map(s => s.trim()).filter(Boolean)[0];
  return first || '全球';
}

function parseEntityListInternal(rawText: string, fallbackCountry?: string): CompetitorInput[] {
  if (!rawText || !rawText.trim()) return [];

  const items = rawText
    .split(/,|，|\n/)
    .map(s => s.trim())
    .filter(Boolean);

  const results: CompetitorInput[] = [];

  for (const item of items) {
    if (item.includes('|')) {
      const parts = item.split('|').map(s => s.trim());
      if (parts.length > 4) {
        for (let i = 0; i < parts.length; i += 4) {
          const rawPart = parts[i];
          const name = cleanCompanyName(rawPart || '');
          if (name) {
            results.push({
              name,
              rawName: rawPart,
              country: parts[i + 1] || fallbackCountry,
              website: parts[i + 2] || undefined,
              description: parts[i + 3] || undefined,
            });
          }
        }
      } else {
        const rawPart = parts[0];
        const name = cleanCompanyName(rawPart || '');
        if (name) {
          results.push({
            name,
            rawName: rawPart,
            country: parts[1] || fallbackCountry,
            website: parts[2] || undefined,
            description: parts[3] || undefined,
          });
        }
      }
    } else {
      const name = cleanCompanyName(item);
      if (name) {
        results.push({
          name,
          rawName: item,
          ...(fallbackCountry ? { country: fallbackCountry } : {}),
        });
      }
    }
  }

  return results;
}

/**
 * 解析竞争对手元数据字符串
 * 支持以下格式：
 * 1. 基础逗号分隔: "TEDi, Europris, Normal, Flying Tiger Copenhagen"
 * 2. 增强竖线/详情格式: "TEDi|德国|https://tedi.com|折扣零售商, Europris|挪威|https://europris.no|杂货连锁"
 *    管道段位: 名称|国家|网站|简介（后三段均可省略；同时兼容无逗号连续管道拼接的 4 段组）
 */
export function parseCompetitorString(rawCompetitors: string, defaultCountry = '全球'): CompetitorInput[] {
  if (!rawCompetitors || !rawCompetitors.trim()) return [];
  const fallbackCountry = getDefaultSingleCountry(defaultCountry);
  return parseEntityListInternal(rawCompetitors, fallbackCountry);
}

function buildSqlRecallPatterns(comp: CompetitorInput): { namePatterns: string[]; domainPattern: string | null } {
  const variants = new Set<string>();
  const addToken = (raw?: string) => {
    if (!raw) return;
    const trimmed = raw.trim();
    if (trimmed.length >= 2) variants.add(trimmed);
  };

  addToken(comp.name);
  addToken(comp.rawName);
  addToken(stripParentheses(comp.name));
  addToken(stripParentheses(comp.rawName || ''));
  addToken(normalizeEntityName(comp.name));

  const apexDomain = extractApexDomain(comp.website);
  if (apexDomain) {
    addToken(apexDomain);
    const sld = extractDomainSld(apexDomain);
    if (sld.length >= 4) {
      addToken(sld);
    }
  }

  return {
    namePatterns: Array.from(variants).map(v => `%${v}%`),
    domainPattern: apexDomain ? `%${apexDomain}%` : null,
  };
}

function mergeRowAliases(row: any): string[] {
  const seen = new Set<string>();
  const aliases: string[] = [];
  const push = (val: unknown) => {
    if (typeof val !== 'string') return;
    const trimmed = val.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      aliases.push(trimmed);
    }
  };

  if (Array.isArray(row.report_aliases)) row.report_aliases.forEach(push);
  if (Array.isArray(row.entity_aliases)) row.entity_aliases.forEach(push);
  splitAliasesMeta(extractHeadMeta(row.head_html, 'company_aliases')).forEach(push);
  return aliases;
}

async function recallCandidateReports(
  dbClient: PoolClient,
  namePatterns: string[],
  domainPattern: string | null,
  sourceReportId: string
): Promise<any[]> {
  // NOTE: 采用 UNION 分支召回 + 结构化列（严禁在 WHERE 中对 content_html 做 SUBSTRING 全表 TOAST 解压）
  // 配合各表的 pg_trgm GIN 索引，将查询从全库扫描降为毫秒级索引命中
  const candidateReportsRes = await dbClient.query(
    `WITH candidate_ids AS (
       SELECT id FROM (
         SELECT re2.report_id AS id
         FROM entities e2
         JOIN report_entities re2 ON re2.entity_id = e2.id AND re2.role = 'primary'
         JOIN reports r2 ON r2.id = re2.report_id
         WHERE r2.category = 'customer'
           AND r2.id <> $3::uuid
           AND e2.canonical_name ILIKE ANY($1::text[])
         UNION
         SELECT re2.report_id AS id
         FROM entities e2
         JOIN report_entities re2 ON re2.entity_id = e2.id AND re2.role = 'primary'
         JOIN reports r2 ON r2.id = re2.report_id
         WHERE $2::text IS NOT NULL
           AND r2.category = 'customer'
           AND r2.id <> $3::uuid
           AND e2.website ILIKE $2
         UNION
         SELECT re2.report_id AS id
         FROM entity_aliases ea2
         JOIN report_entities re2 ON re2.entity_id = ea2.entity_id AND re2.role = 'primary'
         JOIN reports r2 ON r2.id = re2.report_id
         WHERE r2.category = 'customer'
           AND r2.id <> $3::uuid
           AND ea2.alias_name ILIKE ANY($1::text[])
         UNION
         SELECT rea2.report_id AS id
         FROM report_entity_aliases rea2
         JOIN report_entities re2 ON re2.report_id = rea2.report_id AND re2.entity_id = rea2.entity_id AND re2.role = 'primary'
         JOIN reports r2 ON r2.id = rea2.report_id
         WHERE r2.category = 'customer'
           AND r2.id <> $3::uuid
           AND rea2.alias_name ILIKE ANY($1::text[])
         UNION
         SELECT r2.id
         FROM reports r2
         WHERE r2.category = 'customer'
           AND r2.id <> $3::uuid
           AND r2.title ILIKE ANY($1::text[])
       ) matched
       LIMIT 50
     )
     SELECT r.id, r.title, r.market_region,
            e.canonical_name AS primary_company,
            e.website AS entity_website,
            ARRAY_REMOVE(ARRAY_AGG(DISTINCT ea.alias_name), NULL) AS entity_aliases,
            ARRAY_REMOVE(ARRAY_AGG(DISTINCT rea.alias_name), NULL) AS report_aliases,
            SUBSTRING(r.content_html, 1, 6000) AS head_html
     FROM candidate_ids c
     JOIN reports r ON r.id = c.id
     LEFT JOIN report_entities re ON r.id = re.report_id AND re.role = 'primary'
     LEFT JOIN entities e ON re.entity_id = e.id
     LEFT JOIN entity_aliases ea ON e.id = ea.entity_id
     LEFT JOIN report_entity_aliases rea ON r.id = rea.report_id AND rea.entity_id = e.id
     GROUP BY r.id, e.id`,
    [namePatterns, domainPattern, sourceReportId]
  );
  return candidateReportsRes.rows;
}

/**
 * 发现并自动将新竞争对手加入调研任务队列 (research_tasks)
 * 使用与前台 auto_link_entities 统一的三要素（名称/别名 + 官网根域名 + 主市场国）判定标准：
 * 1. reports 报告库三要素消歧：同实体的记录到 matched（供前端/后端超链接兜底），跨国不同域名的不误拦；
 * 2. research_tasks 任务池三要素防重：同国同主体/同域名跳过，跨国不同域名不误拦；
 * 3. 若存在跨国同名报告或任务，新建任务自动附带国别标识（如 "ALDI (Germany)"）。
 */
export async function discoverAndQueueCompetitors(
  dbClient: PoolClient,
  competitorsRaw: string,
  sourceCompanyName: string,
  sourceReportId: string,
  sourceCountry = '全球',
  batchName = '竞品裂变发现',
  sourceCompanyWebsite?: string
): Promise<CompetitorDiscoveryResult> {
  const competitorList = parseCompetitorString(competitorsRaw, sourceCountry);
  const added: string[] = [];
  const skipped: string[] = [];
  const matched: MatchedCompetitorReport[] = [];

  if (competitorList.length === 0) {
    return { added, skipped, matched };
  }

  const baseUrl = (process.env.SITE_URL || 'https://marketgraphic.cn').replace(/\/+$/, '');
  const sourceNorm = normalizeEntityName(stripParentheses(sourceCompanyName));
  const sourceDomain = extractApexDomain(sourceCompanyWebsite);

  for (const comp of competitorList) {
    const compName = comp.name;
    const compNorm = normalizeEntityName(stripParentheses(comp.rawName || compName));
    const compDomain = extractApexDomain(comp.website);

    // 1. 检查是否与母公司自身同名或同根域名
    if (
      (sourceNorm && compNorm && compNorm === sourceNorm) ||
      (sourceDomain && compDomain && compDomain === sourceDomain)
    ) {
      skipped.push(`${compName} (与母公司同一主体)`);
      continue;
    }

    const { namePatterns, domainPattern } = buildSqlRecallPatterns(comp);
    if (namePatterns.length === 0 && !domainPattern) {
      continue;
    }

    let hasCrossCountryConflict = false;

    // 2. 宽召回 reports 中可能相关的客户报告，再用三要素判定器精准消歧
    const candidateRows = await recallCandidateReports(
      dbClient,
      namePatterns,
      domainPattern,
      sourceReportId
    );

    let bestReportMatch: { row: any; tier: 1 | 2; reason: string } | null = null;
    for (const row of candidateRows) {
      const candidate: ReportCandidate = {
        id: row.id,
        title: row.title,
        primaryCompany: row.primary_company,
        marketRegion: row.market_region,
        website: extractHeadMeta(row.head_html, 'company_website') || row.entity_website || null,
        aliases: mergeRowAliases(row),
      };

      const decision = matchCompetitorToReport(comp, candidate);
      if (decision.matched && decision.tier) {
        if (!bestReportMatch || decision.tier < bestReportMatch.tier) {
          bestReportMatch = { row, tier: decision.tier, reason: decision.reason };
          if (decision.tier === 1) break;
        }
      } else if (decision.sameNameDifferentCountry) {
        hasCrossCountryConflict = true;
      }
    }

    if (bestReportMatch) {
      const repId = bestReportMatch.row.id;
      const repTitle = bestReportMatch.row.title || '';
      matched.push({
        competitor: compName,
        rawCompetitor: comp.rawName || compName,
        country: comp.country,
        website: comp.website,
        reportId: repId,
        reportTitle: repTitle,
        reportUrl: `${baseUrl}/reports/${repId}`,
        matchTier: bestReportMatch.tier,
        matchReason: bestReportMatch.reason,
        relationRole: 'competitor',
      });
      skipped.push(`${compName} (已有正式报告: ${repId}, ${bestReportMatch.reason})`);
      continue;
    }

    // 3. 宽召回 research_tasks 任务池，按同国同主体/同域名三要素精准防重
    // NOTE: 拆分为 UNION 避免 OR + COALESCE 导致无法命中 pg_trgm GIN 索引
    const candidateTasksRes = await dbClient.query(
      `SELECT id, seq_no, company_name, country, website, status
       FROM (
         SELECT id, seq_no, company_name, country, website, status
         FROM research_tasks
         WHERE company_name ILIKE ANY($1::text[])
         UNION
         SELECT id, seq_no, company_name, country, website, status
         FROM research_tasks
         WHERE $2::text IS NOT NULL AND website ILIKE $2
       ) t
       ORDER BY seq_no ASC
       LIMIT 50`,
      [namePatterns, domainPattern]
    );

    let matchedTask: TaskCandidate | null = null;
    for (const row of candidateTasksRes.rows as TaskCandidate[]) {
      const decision = matchCompetitorToTask(comp, row);
      if (decision.matched) {
        matchedTask = row;
        break;
      }
      if (decision.sameNameDifferentCountry) {
        hasCrossCountryConflict = true;
      }
    }

    if (matchedTask) {
      skipped.push(
        `${compName} (已在任务池中: #${matchedTask.seq_no} ${matchedTask.company_name} [${matchedTask.status}])`
      );
      continue;
    }

    // 4. 确认无同国/同域已有报告与待办任务：若存在跨国同名主体，自动附加国别标识（如 "ALDI (Germany)"）
    const taskCompanyName = hasCrossCountryConflict
      ? formatTaskCompanyNameWithCountry(compName, comp.country)
      : compName;

    await dbClient.query(
      `INSERT INTO research_tasks (
        batch_name,
        company_name,
        country,
        website,
        industry,
        status,
        source_type,
        source_report_id,
        source_company_name,
        priority
      ) VALUES ($1, $2, $3, $4, $5, 'pending', 'competitor_discovery', $6, $7, 20)
      ON CONFLICT DO NOTHING`,
      [
        batchName,
        taskCompanyName,
        comp.country || getDefaultSingleCountry(sourceCountry),
        comp.website || null,
        comp.description || null,
        sourceReportId,
        sourceCompanyName,
      ]
    );

    added.push(taskCompanyName);
    console.log(
      `[Competitor Discovery] 自动发现新竞品并加入待调研队列: ${taskCompanyName} (${comp.country || sourceCountry}, 来源: ${sourceCompanyName})`
    );
  }

  return { added, skipped, matched };
}

/**
 * 为供应商、母公司、姐妹公司等非竞品关联方匹配平台既有客户报告（仅用于正文超链接补注，不写入 research_tasks 裂变池）。
 * 规则与 publish_report.py (auto_link_entities) 完全对齐：
 * - 若带国家或官网上下文（支持 `名称|国家|网站` 格式）：走 Tier 1 / Tier 2 三要素消歧；
 * - 若无国家且无官网：走 Tier 3 严格保护（清洗后有效字长 >= 4，且命中的候选报告主市场国必须唯一无跨国歧义）。
 */
export async function matchRelatedEntitiesForLinking(
  dbClient: PoolClient,
  groups: Array<{ raw: string; role: 'supplier' | 'sister_parent' }>,
  sourceCompanyName: string,
  sourceReportId: string,
  sourceCompanyWebsite?: string
): Promise<MatchedCompetitorReport[]> {
  const parsedItems: Array<CompetitorInput & { role: 'supplier' | 'sister_parent' }> = [];
  const seenKeys = new Set<string>();

  for (const group of groups) {
    if (!group.raw || !group.raw.trim()) continue;
    // 不强行把当前报告所在国家注入为供应商/母姐妹公司的默认国家（跨国集团/海外供应商常属不同国家）
    const items = parseEntityListInternal(group.raw, undefined);
    for (const item of items) {
      const dedupKey = normalizeEntityName(stripParentheses(item.rawName || item.name));
      if (!dedupKey || seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);
      parsedItems.push({ ...item, role: group.role });
    }
  }

  if (parsedItems.length === 0) return [];

  const baseUrl = (process.env.SITE_URL || 'https://marketgraphic.cn').replace(/\/+$/, '');
  const sourceNorm = normalizeEntityName(stripParentheses(sourceCompanyName));
  const sourceDomain = extractApexDomain(sourceCompanyWebsite);
  const matched: MatchedCompetitorReport[] = [];

  for (const ent of parsedItems) {
    const entName = ent.name;
    const rawName = ent.rawName || entName;
    const primaryName = stripParentheses(rawName) || entName;
    const entNorm = normalizeEntityName(primaryName);
    const entDomain = extractApexDomain(ent.website);

    // 1. 跳过自链（与当前报告主体同名或同根域名）
    if (
      (sourceNorm && entNorm && entNorm === sourceNorm) ||
      (sourceDomain && entDomain && entDomain === sourceDomain)
    ) {
      continue;
    }

    const hasContext = Boolean(ent.country || entDomain);
    const cleanWordLen = stripDiacritics(primaryName)
      .replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '')
      .trim().length;

    // Tier 3 保护：无国家无域名上下文时，有效字长必须 >= 4，防止短词误伤
    if (!hasContext && cleanWordLen < 4) {
      continue;
    }

    const { namePatterns, domainPattern } = buildSqlRecallPatterns(ent);
    if (namePatterns.length === 0 && !domainPattern) continue;

    const candidateRows = await recallCandidateReports(
      dbClient,
      namePatterns,
      domainPattern,
      sourceReportId
    );
    if (candidateRows.length === 0) continue;

    const tier1Matches: Array<{ row: any; reason: string }> = [];
    const tier2Matches: Array<{ row: any; reason: string }> = [];
    const tier3Matches: Array<{ row: any; reason: string }> = [];

    for (const row of candidateRows) {
      const candidate: ReportCandidate = {
        id: row.id,
        title: row.title,
        primaryCompany: row.primary_company,
        marketRegion: row.market_region,
        website: extractHeadMeta(row.head_html, 'company_website') || row.entity_website || null,
        aliases: mergeRowAliases(row),
      };

      // 二次防自链兜底
      const candDomain = extractApexDomain(candidate.website);
      const candNorm = normalizeEntityName(stripParentheses(candidate.primaryCompany || candidate.title));
      if (
        (sourceDomain && candDomain && candDomain === sourceDomain) ||
        (sourceNorm && candNorm && candNorm === sourceNorm)
      ) {
        continue;
      }

      const decision = matchCompetitorToReport(ent, candidate);
      if (!decision.matched || !decision.tier) continue;

      if (decision.tier === 1) {
        tier1Matches.push({ row, reason: decision.reason });
      } else if (hasContext) {
        tier2Matches.push({ row, reason: decision.reason });
      } else {
        tier3Matches.push({
          row,
          reason: `Tier 3 (${ent.role}): 精确名称/别名命中且无跨国歧义`,
        });
      }
    }

    let selected: { row: any; tier: 1 | 2 | 3; reason: string } | null = null;
    if (tier1Matches.length > 0) {
      selected = { ...tier1Matches[0], tier: 1 };
    } else if (tier2Matches.length > 0) {
      selected = { ...tier2Matches[0], tier: 2 };
    } else if (tier3Matches.length > 0) {
      // 无国家/无域名上下文时，若命中多个不同主市场国的同名实体则存在跨国歧义，坚决不盲链
      const distinctPrimaryCountries = new Set<string>();
      for (const m of tier3Matches) {
        const countries = extractNormalizedCountries(m.row.market_region, m.row.title);
        if (countries.length > 0) distinctPrimaryCountries.add(countries[0]);
      }
      if (tier3Matches.length === 1 || distinctPrimaryCountries.size <= 1) {
        selected = { ...tier3Matches[0], tier: 3 };
      }
    }

    if (selected) {
      const repId = selected.row.id;
      const repTitle = selected.row.title || '';
      matched.push({
        competitor: entName,
        rawCompetitor: rawName,
        country: ent.country,
        website: ent.website,
        reportId: repId,
        reportTitle: repTitle,
        reportUrl: `${baseUrl}/reports/${repId}`,
        matchTier: selected.tier,
        matchReason: selected.reason,
        relationRole: ent.role,
      });
    }
  }

  return matched;
}
