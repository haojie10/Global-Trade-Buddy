import { PoolClient } from 'pg';
import { RETAILER_ENTITIES } from './entity-constants';
import { extractSpecificCountries } from './country-helpers';

/**
 * 校验实体名是否为已知的大型零售商/渠道商/超市
 */
export function isRetailerEntity(name?: string | null): boolean {
  if (!name) return false;
  const norm = name.toLowerCase().trim();
  if (RETAILER_ENTITIES.has(norm)) return true;

  // 模糊/子串匹配（忽略常见后缀如 limited, inc, corp, stores, group）
  const cleanName = norm.replace(/\b(limited|ltd|inc|corp|corporation|group|stores|retail|co|kgaa|gmbh|ag)\b/gi, '').trim();
  for (const r of Array.from(RETAILER_ENTITIES)) {
    if (norm === r || cleanName === r || (r.length >= 3 && norm.includes(r))) {
      return true;
    }
  }
  return false;
}

/**
 * 计算两篇报告的具体国家交集（剔除“全球”及所有大洲/泛区域词）
 */
export function getCommonCountries(
  marketA?: string | null,
  marketB?: string | null,
  countriesA?: string[] | null,
  countriesB?: string[] | null
): string[] {
  const listA = extractSpecificCountries(marketA, countriesA);
  const listB = extractSpecificCountries(marketB, countriesB);

  if (listA.length === 0 || listB.length === 0) {
    return [];
  }

  const setB = new Set(listB);
  return listA.filter(c => setB.has(c));
}

/**
 * 校验两篇报告是否存在共同的具体国家（不再把“全球”或大洲作为通配）
 */
export function isSameMarket(
  marketA?: string | null,
  marketB?: string | null,
  countriesA?: string[] | null,
  countriesB?: string[] | null
): boolean {
  return getCommonCountries(marketA, marketB, countriesA, countriesB).length > 0;
}

export interface ReportEntityItem {
  role: string;
  canonical_name: string;
  entity_type?: string;
}

interface PreparedReport {
  id: string;
  category: string;
  specificCountries: string[];
  specificCountriesSet: Set<string>;
  primaryEntityId: string | null;
  primaryNameLower: string;
  isRetailer: boolean;
  entMap: Map<string, ReportEntityItem>;
  entByNameLower: Map<string, ReportEntityItem>;
  productsLowerSet: Set<string>;
  channelEntityIds: string[];
}

export interface ComputedRelationRow {
  report_id_a: string;
  report_id_b: string;
  relation_key: string;
  market_region: string;
  relation_type: string;
}

function isOrgEntity(ent: ReportEntityItem): boolean {
  return (
    ['company', 'competitor', 'channel'].includes(ent.entity_type || '') ||
    ['company', 'competitor', 'channel', 'supplier', 'customer', 'primary', 'sister_parent'].includes(ent.role)
  );
}

function prepareReport(
  id: string,
  category: string,
  marketRegion: string | null,
  countries: string[] | null | undefined,
  primaryEntityId: string | null,
  primaryName: string | null,
  entMap: Map<string, ReportEntityItem>
): PreparedReport {
  const specificCountries = extractSpecificCountries(marketRegion, countries);
  const specificCountriesSet = new Set(specificCountries);
  const primaryNameLower = (primaryName || '').toLowerCase().trim();
  const entByNameLower = new Map<string, ReportEntityItem>();
  const productsLowerSet = new Set<string>();
  const channelEntityIds: string[] = [];

  for (const [entId, ent] of entMap.entries()) {
    const lower = ent.canonical_name.toLowerCase().trim();
    if (lower && !entByNameLower.has(lower)) {
      entByNameLower.set(lower, ent);
    }
    if (ent.role === 'product' || ent.entity_type === 'product') {
      if (lower) productsLowerSet.add(lower);
    }
    if (ent.role === 'channel' && entId !== primaryEntityId) {
      channelEntityIds.push(entId);
    }
  }

  return {
    id,
    category,
    specificCountries,
    specificCountriesSet,
    primaryEntityId,
    primaryNameLower,
    isRetailer: isRetailerEntity(primaryNameLower),
    entMap,
    entByNameLower,
    productsLowerSet,
    channelEntityIds,
  };
}

/**
 * 实体精确匹配（O(1) 优先按实体 ID，其次按规范名忽略大小写精确相等；禁止无保护子串包含以免短词误连）
 */
function findEntityInPrepared(
  rep: PreparedReport,
  targetEntityId?: string | null,
  targetNameLower?: string
): ReportEntityItem | null {
  if (targetEntityId && rep.entMap.has(targetEntityId)) {
    return rep.entMap.get(targetEntityId)!;
  }
  if (targetNameLower && rep.entByNameLower.has(targetNameLower)) {
    return rep.entByNameLower.get(targetNameLower)!;
  }
  return null;
}

/**
 * 评估两篇预处理报告之间的关系连线（单篇与全量共用，保证 100% 规则一致）
 */
function evaluateReportPairRelation(repA: PreparedReport, repB: PreparedReport): ComputedRelationRow | null {
  const catA = repA.category;
  const catB = repB.category;

  // 计算具体国家交集（仅在双方均有具体国家时才存在交集）
  const commonCountries: string[] = [];
  if (repA.specificCountries.length > 0 && repB.specificCountries.length > 0) {
    for (const c of repA.specificCountries) {
      if (repB.specificCountriesSet.has(c)) {
        commonCountries.push(c);
      }
    }
  }
  const inSameMarket = commonCountries.length > 0;

  let finalRelType: string | null = null;
  let finalRelKey = '';
  let sourceReportId = repA.id;
  let targetReportIdCol = repB.id;

  // ==========================================
  // 分支一：品类报告 VS 品类报告
  // ==========================================
  if (catA === 'product' && catB === 'product') {
    if (inSameMarket) {
      let sharedCompany = false;
      for (const [entIdA, dataA] of repA.entMap.entries()) {
        if (isOrgEntity(dataA) && repB.entMap.has(entIdA)) {
          sharedCompany = true;
          break;
        }
      }
      if (sharedCompany) {
        finalRelType = 'mention';
        finalRelKey = '涉及关系';
        if (repA.id > repB.id) {
          sourceReportId = repB.id;
          targetReportIdCol = repA.id;
        }
      }
    }
  }
  // ==========================================
  // 分支二：品类报告 VS 公司报告
  // ==========================================
  else if (
    (catA === 'product' && catB === 'customer') ||
    (catA === 'customer' && catB === 'product')
  ) {
    if (!inSameMarket) return null;

    const prodRep = catA === 'product' ? repA : repB;
    const custRep = catA === 'customer' ? repA : repB;

    // 优先级 1：经营关系 (operation) — 严格限制具体国家交集
    let companyInProdAsChannelOrSupplier = false;
    if (custRep.primaryEntityId || custRep.primaryNameLower) {
      const matchInProd = findEntityInPrepared(prodRep, custRep.primaryEntityId, custRep.primaryNameLower);
      if (matchInProd && (matchInProd.role === 'channel' || matchInProd.role === 'supplier')) {
        companyInProdAsChannelOrSupplier = true;
      }
    }

    let companyOperatesProduct = false;
    if (!companyInProdAsChannelOrSupplier && (prodRep.primaryEntityId || prodRep.primaryNameLower)) {
      const matchInCust = findEntityInPrepared(custRep, prodRep.primaryEntityId, prodRep.primaryNameLower);
      if (matchInCust && (matchInCust.role === 'product' || matchInCust.entity_type === 'product')) {
        companyOperatesProduct = true;
      }
    }

    if (companyInProdAsChannelOrSupplier || companyOperatesProduct) {
      finalRelType = 'operation';
      finalRelKey = '经营关系';
      sourceReportId = custRep.id;
      targetReportIdCol = prodRep.id;
    }

    // 优先级 2：涉及关系 (mention) — 严格限制具体国家交集 (精确匹配兜底)
    if (!finalRelType) {
      let hasSharedProduct = false;
      for (const [custEntId, custEnt] of custRep.entMap.entries()) {
        if (custEnt.role === 'product' || custEnt.entity_type === 'product') {
          const matchedInProd = findEntityInPrepared(
            prodRep,
            custEntId,
            custEnt.canonical_name.toLowerCase().trim()
          );
          if (matchedInProd) {
            hasSharedProduct = true;
            break;
          }
        }
      }

      if (hasSharedProduct) {
        finalRelType = 'mention';
        finalRelKey = '涉及关系';
        if (repA.id > repB.id) {
          sourceReportId = repB.id;
          targetReportIdCol = repA.id;
        }
      }
    }
  }
  // ==========================================
  // 分支三：公司报告 VS 公司报告
  // ==========================================
  else if (catA === 'customer' && catB === 'customer') {
    const isRetailerA = repA.isRetailer;
    const isRetailerB = repB.isRetailer;

    // 优先级 1: 竞争关系 (competitor) — 必须存在同国家交集
    if (inSameMarket) {
      const aHasBAsComp = Boolean(
        repB.primaryEntityId &&
        repA.entMap.has(repB.primaryEntityId) &&
        repA.entMap.get(repB.primaryEntityId)!.role === 'competitor'
      );
      const bHasAAsComp = Boolean(
        repA.primaryEntityId &&
        repB.entMap.has(repA.primaryEntityId) &&
        repB.entMap.get(repA.primaryEntityId)!.role === 'competitor'
      );

      let hasCompByChannel = false;
      if (!aHasBAsComp && !bHasAAsComp && repA.productsLowerSet.size > 0 && repB.productsLowerSet.size > 0 && repA.channelEntityIds.length > 0) {
        let hasIntersectingProduct = false;
        for (const p of repA.productsLowerSet) {
          if (repB.productsLowerSet.has(p)) {
            hasIntersectingProduct = true;
            break;
          }
        }
        if (hasIntersectingProduct) {
          for (const chanId of repA.channelEntityIds) {
            if (chanId !== repB.primaryEntityId) {
              const dataB = repB.entMap.get(chanId);
              if (dataB && dataB.role === 'channel') {
                hasCompByChannel = true;
                break;
              }
            }
          }
        }
      }

      const isCrossRetailerBrand = isRetailerA !== isRetailerB;
      if ((aHasBAsComp || bHasAAsComp || hasCompByChannel) && !isCrossRetailerBrand) {
        finalRelType = 'competitor';
        finalRelKey = '同业竞争';
        if (repA.id > repB.id) {
          sourceReportId = repB.id;
          targetReportIdCol = repA.id;
        }
      }
    }

    // 优先级 2: 供销关系 (supplier)
    // 显式标注的 supplier/customer 允许跨国；仅由零售商 channel 推导的供销必须同国家
    if (!finalRelType) {
      const isBothRetailers = isRetailerA && isRetailerB;

      if (!isBothRetailers) {
        let isASupplierOfB = false;
        let isBSupplierOfA = false;

        if (repB.primaryEntityId || repB.primaryNameLower) {
          const entInA = findEntityInPrepared(repA, repB.primaryEntityId, repB.primaryNameLower);
          if (entInA) {
            if (entInA.role === 'supplier') {
              isBSupplierOfA = true;
            } else if (entInA.role === 'customer') {
              isASupplierOfB = true;
            } else if (inSameMarket && entInA.role === 'channel' && isRetailerB) {
              isASupplierOfB = true;
            }
          }
        }

        if (repA.primaryEntityId || repA.primaryNameLower) {
          const entInB = findEntityInPrepared(repB, repA.primaryEntityId, repA.primaryNameLower);
          if (entInB) {
            if (entInB.role === 'supplier') {
              isASupplierOfB = true;
            } else if (entInB.role === 'customer') {
              isBSupplierOfA = true;
            } else if (inSameMarket && entInB.role === 'channel' && isRetailerA) {
              isBSupplierOfA = true;
            }
          }
        }

        if (isASupplierOfB) {
          finalRelType = 'supplier';
          finalRelKey = '供销渠道';
          sourceReportId = repA.id;
          targetReportIdCol = repB.id;
        } else if (isBSupplierOfA) {
          finalRelType = 'supplier';
          finalRelKey = '供销渠道';
          sourceReportId = repB.id;
          targetReportIdCol = repA.id;
        }
      }
    }

    // 优先级 3: 涉及关系 (mention) — 必须同国家；仅互提主体或共享共同渠道（去掉共享产品大类等无关实体共现）
    if (!finalRelType && inSameMarket) {
      const mentionsEachOther =
        Boolean((repB.primaryEntityId || repB.primaryNameLower) && findEntityInPrepared(repA, repB.primaryEntityId, repB.primaryNameLower) !== null) ||
        Boolean((repA.primaryEntityId || repA.primaryNameLower) && findEntityInPrepared(repB, repA.primaryEntityId, repA.primaryNameLower) !== null);

      let hasSharedChannel = false;
      if (!mentionsEachOther && repA.channelEntityIds.length > 0) {
        for (const chanId of repA.channelEntityIds) {
          if (chanId !== repB.primaryEntityId) {
            const dataB = repB.entMap.get(chanId);
            if (dataB && dataB.role === 'channel') {
              hasSharedChannel = true;
              break;
            }
          }
        }
      }

      if (mentionsEachOther || hasSharedChannel) {
        finalRelType = 'mention';
        finalRelKey = '涉及关系';
        if (repA.id > repB.id) {
          sourceReportId = repB.id;
          targetReportIdCol = repA.id;
        }
      }
    }
  }

  if (!finalRelType) return null;

  let relationMarketRegion: string;
  if (commonCountries.length > 0) {
    relationMarketRegion = commonCountries.join(', ');
  } else {
    const combinedCountries = Array.from(
      new Set([...repA.specificCountries, ...repB.specificCountries])
    );
    relationMarketRegion = combinedCountries.length > 0 ? combinedCountries.join(', ') : '跨国';
  }

  return {
    report_id_a: sourceReportId,
    report_id_b: targetReportIdCol,
    relation_key: finalRelKey,
    market_region: relationMarketRegion,
    relation_type: finalRelType,
  };
}

/**
 * 批量写入 relations 表（使用 UNNEST 分批，支持数万至数十万条连线高效入库）
 */
async function batchInsertRelations(
  rows: ComputedRelationRow[],
  dbClient: PoolClient,
  batchSize = 5000
): Promise<void> {
  if (rows.length === 0) return;

  for (let start = 0; start < rows.length; start += batchSize) {
    const chunk = rows.slice(start, start + batchSize);
    const colA = chunk.map(r => r.report_id_a);
    const colB = chunk.map(r => r.report_id_b);
    const colKey = chunk.map(r => r.relation_key);
    const colRegion = chunk.map(r => r.market_region);
    const colType = chunk.map(r => r.relation_type);

    await dbClient.query(
      `INSERT INTO relations (report_id_a, report_id_b, relation_key, market_region, relation_type)
       SELECT * FROM UNNEST($1::uuid[], $2::uuid[], $3::text[], $4::text[], $5::text[])
       ON CONFLICT (report_id_a, report_id_b, relation_key)
       DO UPDATE SET relation_type = EXCLUDED.relation_type, market_region = EXCLUDED.market_region`,
      [colA, colB, colKey, colRegion, colType]
    );
  }
}

/**
 * 为单个报告重算与全库其它报告的关系连线并存入 relations 表
 */
export async function computeRelationsForReport(
  targetReportId: string,
  targetCategory: string,
  targetMarketRegion: string | null,
  currentEntMap: Map<string, ReportEntityItem>,
  primaryEntNameA: string,
  primaryEntityIdA: string | null,
  dbClient: PoolClient,
  targetCountries?: string[]
) {
  // 1. 删除与当前报告相关的旧关系
  await dbClient.query('DELETE FROM relations WHERE report_id_a = $1 OR report_id_b = $1', [targetReportId]);

  // 1.5 读取当前报告在 report_countries 中的规范国家（如调用方未显式传入）
  let resolvedTargetCountries = targetCountries;
  if (!resolvedTargetCountries) {
    const targetCtyRes = await dbClient.query(
      `SELECT c.name
       FROM report_countries rc
       JOIN countries c ON rc.country_id = c.id
       WHERE rc.report_id = $1`,
      [targetReportId]
    );
    resolvedTargetCountries = targetCtyRes.rows.map((r: any) => r.name);
  }

  const repA = prepareReport(
    targetReportId,
    targetCategory,
    targetMarketRegion,
    resolvedTargetCountries,
    primaryEntityIdA,
    primaryEntNameA,
    currentEntMap
  );

  // 2. 读取全库其它报告及其主体与规范国家
  const otherReportsRes = await dbClient.query(
    `SELECT r.id AS b_report_id, r.title AS b_title, r.category AS b_category, r.market_region AS b_market_region,
            r.primary_entity_id AS b_primary_id, e.canonical_name AS b_primary_name,
            COALESCE((
              SELECT ARRAY_AGG(c.name)
              FROM report_countries rc
              JOIN countries c ON rc.country_id = c.id
              WHERE rc.report_id = r.id
            ), ARRAY[]::text[]) AS b_countries
     FROM reports r
     LEFT JOIN entities e ON r.primary_entity_id = e.id
     WHERE r.id != $1`,
    [targetReportId]
  );

  const otherReportIds = otherReportsRes.rows.map(r => r.b_report_id);
  if (otherReportIds.length === 0) return;

  // 3. 读取其它报告的所有实体
  const otherEntsRes = await dbClient.query(
    `SELECT re.report_id, re.entity_id, re.role, e.canonical_name, e.entity_type
     FROM report_entities re
     JOIN entities e ON re.entity_id = e.id
     WHERE re.report_id = ANY($1)`,
    [otherReportIds]
  );

  const otherRepEntMap = new Map<string, Map<string, ReportEntityItem>>();
  for (const row of otherEntsRes.rows) {
    if (!otherRepEntMap.has(row.report_id)) {
      otherRepEntMap.set(row.report_id, new Map());
    }
    otherRepEntMap.get(row.report_id)!.set(row.entity_id, {
      role: row.role,
      canonical_name: row.canonical_name,
      entity_type: row.entity_type
    });
  }

  // 4. 遍历与其它报告进行关系判断并批量写入
  const toInsert: ComputedRelationRow[] = [];
  for (const otherRep of otherReportsRes.rows) {
    const entMapB = otherRepEntMap.get(otherRep.b_report_id) || new Map();
    const repB = prepareReport(
      otherRep.b_report_id,
      otherRep.b_category,
      otherRep.b_market_region,
      Array.isArray(otherRep.b_countries) ? otherRep.b_countries : [],
      otherRep.b_primary_id,
      otherRep.b_primary_name,
      entMapB
    );

    const rel = evaluateReportPairRelation(repA, repB);
    if (rel) {
      toInsert.push(rel);
    }
  }

  if (toInsert.length > 0) {
    await batchInsertRelations(toInsert, dbClient);
  }
}

export interface RecalculateResult {
  totalReports: number;
  totalRelations: number;
  byType?: Record<string, number>;
}

/**
 * 全量重算图谱中所有报告的关系：
 * 使用倒排索引精准召回候选对（避免 2 万级报告 O(N²) 2 亿次暴力配对）+ UNNEST 批量写入 + 事务保护
 */
export async function recalculateAllRelations(dbClient: PoolClient): Promise<RecalculateResult> {
  const t0 = Date.now();
  // 1. 一次性读取全库报告、规范国家与实体（共 3 次查询）
  const [reportsRes, countriesRes, entsRes] = await Promise.all([
    dbClient.query(
      `SELECT r.id, r.category, r.market_region, r.primary_entity_id, e.canonical_name AS primary_name
       FROM reports r
       LEFT JOIN entities e ON r.primary_entity_id = e.id`
    ),
    dbClient.query(
      `SELECT rc.report_id, c.name
       FROM report_countries rc
       JOIN countries c ON rc.country_id = c.id`
    ),
    dbClient.query(
      `SELECT re.report_id, re.entity_id, re.role, e.canonical_name, e.entity_type
       FROM report_entities re
       JOIN entities e ON re.entity_id = e.id`
    ),
  ]);

  const rawReports = reportsRes.rows;
  if (rawReports.length === 0) {
    await dbClient.query('TRUNCATE TABLE relations');
    return { totalReports: 0, totalRelations: 0, byType: {} };
  }

  const countriesByReport = new Map<string, string[]>();
  for (const row of countriesRes.rows) {
    let list = countriesByReport.get(row.report_id);
    if (!list) {
      list = [];
      countriesByReport.set(row.report_id, list);
    }
    list.push(row.name);
  }

  const entsByReport = new Map<string, Map<string, ReportEntityItem>>();
  for (const row of entsRes.rows) {
    let map = entsByReport.get(row.report_id);
    if (!map) {
      map = new Map();
      entsByReport.set(row.report_id, map);
    }
    map.set(row.entity_id, {
      role: row.role,
      canonical_name: row.canonical_name,
      entity_type: row.entity_type,
    });
  }

  // 2. 预处理所有报告（仅 customer 和 product 参与连线）
  const prepared: PreparedReport[] = [];
  for (const r of rawReports) {
    const cat = r.category || 'customer';
    if (cat !== 'customer' && cat !== 'product') continue;
    const mergedCountries = Array.isArray(r.countries)
      ? r.countries
      : (countriesByReport.get(r.id) || []);
    prepared.push(
      prepareReport(
        r.id,
        cat,
        r.market_region || '',
        mergedCountries,
        r.primary_entity_id,
        r.primary_name,
        entsByReport.get(r.id) || new Map()
      )
    );
  }

  const n = prepared.length;

  // 3. 构建倒排索引，100% 召回所有可能产生连线的报告对
  const reportsByPrimaryId = new Map<string, number[]>();
  const reportsByPrimaryName = new Map<string, number[]>();
  const custByCountryAndChannel = new Map<string, number[]>();
  const prodByCountryAndOrgEnt = new Map<string, number[]>();
  const prodByCountryAndEntId = new Map<string, number[]>();
  const prodByCountryAndEntName = new Map<string, number[]>();

  const pushToMap = (map: Map<string, number[]>, key: string, idx: number) => {
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    list.push(idx);
  };

  for (let i = 0; i < n; i++) {
    const rep = prepared[i];
    if (rep.primaryEntityId) {
      pushToMap(reportsByPrimaryId, rep.primaryEntityId, i);
    }
    if (rep.primaryNameLower) {
      pushToMap(reportsByPrimaryName, rep.primaryNameLower, i);
    }

    if (rep.category === 'customer') {
      if (rep.specificCountries.length > 0 && rep.channelEntityIds.length > 0) {
        for (const country of rep.specificCountries) {
          for (const chanId of rep.channelEntityIds) {
            pushToMap(custByCountryAndChannel, `${country}\0${chanId}`, i);
          }
        }
      }
    } else if (rep.category === 'product') {
      if (rep.specificCountries.length > 0) {
        for (const country of rep.specificCountries) {
          for (const [entId, ent] of rep.entMap.entries()) {
            pushToMap(prodByCountryAndEntId, `${country}\0${entId}`, i);
            const lower = ent.canonical_name.toLowerCase().trim();
            if (lower) {
              pushToMap(prodByCountryAndEntName, `${country}\0${lower}`, i);
            }
            if (isOrgEntity(ent)) {
              pushToMap(prodByCountryAndOrgEnt, `${country}\0${entId}`, i);
            }
          }
        }
      }
    }
  }

  // 4. 按 minIdx 归集跨桶候选边（主体提及 + 公司产品命中品类实体），再用版本号位图 O(1) 去重求值
  const adjGreater: number[][] = Array.from({ length: n }, () => []);
  const addUndirectedCandidate = (u: number, v: number) => {
    if (u === v) return;
    if (u < v) adjGreater[u].push(v);
    else adjGreater[v].push(u);
  };

  for (let i = 0; i < n; i++) {
    const rep = prepared[i];

    // 4.1 实体命中其它报告主体（覆盖竞争互标、供销含跨国、互提主体、经营条件1/2）
    for (const [entId, ent] of rep.entMap.entries()) {
      const byId = reportsByPrimaryId.get(entId);
      if (byId) {
        for (let k = 0; k < byId.length; k++) addUndirectedCandidate(i, byId[k]);
      }
      const lower = ent.canonical_name.toLowerCase().trim();
      if (lower) {
        const byName = reportsByPrimaryName.get(lower);
        if (byName) {
          for (let k = 0; k < byName.length; k++) addUndirectedCandidate(i, byName[k]);
        }
      }
    }

    // 4.2 公司报告的 product 实体命中同国家品类报告实体（覆盖分支二 mention）
    if (rep.category === 'customer' && rep.specificCountries.length > 0 && rep.productsLowerSet.size > 0) {
      for (const country of rep.specificCountries) {
        for (const [entId, ent] of rep.entMap.entries()) {
          if (ent.role === 'product' || ent.entity_type === 'product') {
            const byId = prodByCountryAndEntId.get(`${country}\0${entId}`);
            if (byId) {
              for (let k = 0; k < byId.length; k++) addUndirectedCandidate(i, byId[k]);
            }
            const lower = ent.canonical_name.toLowerCase().trim();
            if (lower) {
              const byName = prodByCountryAndEntName.get(`${country}\0${lower}`);
              if (byName) {
                for (let k = 0; k < byName.length; k++) addUndirectedCandidate(i, byName[k]);
              }
            }
          }
        }
      }
    }
  }

  // 记录每篇报告归属的“同国家共享渠道”桶与“同国家品类共享组织”桶（桶内下标天生升序）
  const bucketsByReport: Array<Array<{ list: number[]; pos: number }>> = Array.from({ length: n }, () => []);
  const attachBuckets = (bucketMap: Map<string, number[]>) => {
    for (const list of bucketMap.values()) {
      if (list.length < 2) continue;
      for (let pos = 0; pos < list.length - 1; pos++) {
        bucketsByReport[list[pos]].push({ list, pos });
      }
    }
  };
  attachBuckets(custByCountryAndChannel);
  attachBuckets(prodByCountryAndOrgEnt);

  // 5. 流式去重并计算最终连线（每对 (i, j) 严格只评估 1 次）
  const seenStamp = new Int32Array(n);
  const allRelations: ComputedRelationRow[] = [];
  const byType: Record<string, number> = {};

  for (let i = 0; i < n; i++) {
    const stamp = i + 1;
    const repI = prepared[i];

    const evalCandidate = (j: number) => {
      if (j <= i || seenStamp[j] === stamp) return;
      seenStamp[j] = stamp;
      const rel = evaluateReportPairRelation(repI, prepared[j]);
      if (rel) {
        allRelations.push(rel);
        byType[rel.relation_type] = (byType[rel.relation_type] || 0) + 1;
      }
    };

    const directNeighbors = adjGreater[i];
    for (let k = 0; k < directNeighbors.length; k++) {
      evalCandidate(directNeighbors[k]);
    }
    // 立即释放当前行邻接数组，降低峰值内存
    adjGreater[i] = [];

    const reportBuckets = bucketsByReport[i];
    for (let b = 0; b < reportBuckets.length; b++) {
      const { list, pos } = reportBuckets[b];
      for (let k = pos + 1; k < list.length; k++) {
        evalCandidate(list[k]);
      }
    }
    bucketsByReport[i] = [];
  }

  // 6. 在单个事务内清空旧连线并分批写入新连线（异常自动回滚，避免中途清空线上数据）
  const tComputeEnd = Date.now();
  await dbClient.query('BEGIN');
  try {
    await dbClient.query('TRUNCATE TABLE relations');
    await batchInsertRelations(allRelations, dbClient);
    await dbClient.query('COMMIT');
  } catch (err) {
    await dbClient.query('ROLLBACK');
    throw err;
  }

  console.log(
    `[recalculateAllRelations] reports=${rawReports.length}, relations=${allRelations.length}, ` +
    `computeMs=${tComputeEnd - t0}, writeMs=${Date.now() - tComputeEnd}, byType=${JSON.stringify(byType)}`
  );

  return {
    totalReports: rawReports.length,
    totalRelations: allRelations.length,
    byType,
  };
}
