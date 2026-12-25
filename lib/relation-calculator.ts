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

/**
 * 实体精确匹配（优先按实体 ID，其次按规范名忽略大小写精确相等；禁止无保护子串包含以免短词误连）
 */
function findEntityInReport(
  entsMap: Map<string, { role: string; canonical_name: string; entity_type?: string }>,
  targetEntityId: string,
  targetCanonicalName?: string
): { role: string; canonical_name: string; entity_type?: string } | null {
  if (targetEntityId && entsMap.has(targetEntityId)) {
    return entsMap.get(targetEntityId)!;
  }

  if (targetCanonicalName) {
    const nameLower = targetCanonicalName.toLowerCase().trim();
    if (!nameLower) return null;
    for (const ent of entsMap.values()) {
      const canonicalLower = ent.canonical_name.toLowerCase().trim();
      if (canonicalLower === nameLower) {
        return ent;
      }
    }
  }

  return null;
}

export interface ReportEntityItem {
  role: string;
  canonical_name: string;
  entity_type?: string;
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

  // 4. 遍历与其它报告进行关系判断
  for (const otherRep of otherReportsRes.rows) {
    const bReportId = otherRep.b_report_id;
    const bCategory = otherRep.b_category;
    const bMarketRegion = otherRep.b_market_region;
    const bCountries: string[] = Array.isArray(otherRep.b_countries) ? otherRep.b_countries : [];
    const bPrimaryId = otherRep.b_primary_id;
    const bPrimaryName = otherRep.b_primary_name ? otherRep.b_primary_name.toLowerCase().trim() : '';

    const entMapB = otherRepEntMap.get(bReportId) || new Map();

    let finalRelType: string | null = null;
    let finalRelKey: string = '';
    let sourceReportId = targetReportId;
    let targetReportIdCol = bReportId;

    const commonCountries = getCommonCountries(
      targetMarketRegion,
      bMarketRegion,
      resolvedTargetCountries,
      bCountries
    );
    const inSameMarket = commonCountries.length > 0;

    // ==========================================
    // 分支一：品类报告 VS 品类报告
    // ==========================================
    if (targetCategory === 'product' && bCategory === 'product') {
      if (inSameMarket) {
        // 同国家下共享任意 company / competitor / channel 物理实体构成“涉及关系”
        const sharedCompany = Array.from(currentEntMap.entries()).some(([entIdA, dataA]) => {
          const isOrgEntity =
            ['company', 'competitor', 'channel'].includes(dataA.entity_type || '') ||
            ['company', 'competitor', 'channel', 'supplier', 'customer', 'primary', 'sister_parent'].includes(dataA.role);
          if (isOrgEntity) {
            return entMapB.has(entIdA);
          }
          return false;
        });

        if (sharedCompany) {
          finalRelType = 'mention';
          finalRelKey = '涉及关系';
          if (targetReportId > bReportId) {
            sourceReportId = bReportId;
            targetReportIdCol = targetReportId;
          }
        }
      }
    }
    // ==========================================
    // 分支二：品类报告 VS 公司报告
    // ==========================================
    else if (
      (targetCategory === 'product' && bCategory === 'customer') ||
      (targetCategory === 'customer' && bCategory === 'product')
    ) {
      const prodCategoryReportId = targetCategory === 'product' ? targetReportId : bReportId;
      const custReportId = targetCategory === 'customer' ? targetReportId : bReportId;
      const entsProd = targetCategory === 'product' ? currentEntMap : entMapB;
      const entsCust = targetCategory === 'customer' ? currentEntMap : entMapB;
      const custPrimaryName = targetCategory === 'customer' ? primaryEntNameA : bPrimaryName;
      const custPrimaryId = targetCategory === 'customer' ? primaryEntityIdA : bPrimaryId;

      // 优先级 1：经营关系 (operation) — 严格限制具体国家交集
      if (inSameMarket) {
        // 条件1: 品类报告关联的渠道或供应商与公司报告的主体一致
        let companyInProdAsChannelOrSupplier = false;
        if (custPrimaryId || custPrimaryName) {
          const matchInProd = findEntityInReport(entsProd, custPrimaryId || '', custPrimaryName);
          if (matchInProd && (matchInProd.role === 'channel' || matchInProd.role === 'supplier')) {
            companyInProdAsChannelOrSupplier = true;
          }
        }

        // 条件2: 公司报告的产品(role=product)与品类报告的主体一致
        let companyOperatesProduct = false;
        const prodPrimaryName = targetCategory === 'product' ? primaryEntNameA : bPrimaryName;
        const prodPrimaryId = targetCategory === 'product' ? primaryEntityIdA : bPrimaryId;
        if (prodPrimaryId || prodPrimaryName) {
          const matchInCust = findEntityInReport(entsCust, prodPrimaryId || '', prodPrimaryName);
          if (matchInCust && (matchInCust.role === 'product' || matchInCust.entity_type === 'product')) {
            companyOperatesProduct = true;
          }
        }

        if (companyInProdAsChannelOrSupplier || companyOperatesProduct) {
          finalRelType = 'operation';
          finalRelKey = '经营关系';
          sourceReportId = custReportId;
          targetReportIdCol = prodCategoryReportId;
        }
      }

      // 优先级 2：涉及关系 (mention) — 严格限制具体国家交集 (精确匹配兜底)
      if (!finalRelType && inSameMarket) {
        let hasSharedProduct = false;
        for (const [custEntId, custEnt] of entsCust.entries()) {
          if (custEnt.role === 'product' || custEnt.entity_type === 'product') {
            const matchedInProd = findEntityInReport(entsProd, custEntId, custEnt.canonical_name);
            if (matchedInProd) {
              hasSharedProduct = true;
              break;
            }
          }
        }

        if (hasSharedProduct) {
          finalRelType = 'mention';
          finalRelKey = '涉及关系';
          if (targetReportId > bReportId) {
            sourceReportId = bReportId;
            targetReportIdCol = targetReportId;
          }
        }
      }
    }
    // ==========================================
    // 分支三：公司报告 VS 公司报告
    // ==========================================
    else if (targetCategory === 'customer' && bCategory === 'customer') {
      const isRetailerA = isRetailerEntity(primaryEntNameA);
      const isRetailerB = isRetailerEntity(bPrimaryName);

      // 优先级 1: 竞争关系 (competitor) — 必须存在同国家交集
      if (inSameMarket) {
        const aHasBAsComp = bPrimaryId && currentEntMap.has(bPrimaryId) && currentEntMap.get(bPrimaryId)!.role === 'competitor';
        const bHasAAsComp = primaryEntityIdA && entMapB.has(primaryEntityIdA) && entMapB.get(primaryEntityIdA)!.role === 'competitor';

        const productsA = Array.from(currentEntMap.values())
          .filter(ent => ent.role === 'product' || ent.entity_type === 'product')
          .map(ent => ent.canonical_name.toLowerCase().trim());
        const productsB = Array.from(entMapB.values())
          .filter(ent => ent.role === 'product' || ent.entity_type === 'product')
          .map(ent => ent.canonical_name.toLowerCase().trim());
        const hasIntersectingProduct = productsA.some(p => productsB.includes(p));

        const hasSharedChannel = hasIntersectingProduct && Array.from(currentEntMap.entries()).some(([entIdA, dataA]) => {
          if (dataA.role === 'channel') {
            const dataB = entMapB.get(entIdA);
            return dataB && dataB.role === 'channel' && entIdA !== primaryEntityIdA && entIdA !== bPrimaryId;
          }
          return false;
        });

        const isCrossRetailerBrand = (isRetailerA !== isRetailerB);

        if ((aHasBAsComp || bHasAAsComp || hasSharedChannel) && !isCrossRetailerBrand) {
          finalRelType = 'competitor';
          finalRelKey = '同业竞争';
          if (targetReportId > bReportId) {
            sourceReportId = bReportId;
            targetReportIdCol = targetReportId;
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

          if (bPrimaryId || bPrimaryName) {
            const entInA = findEntityInReport(currentEntMap, bPrimaryId || '', bPrimaryName);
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

          if (primaryEntityIdA || primaryEntNameA) {
            const entInB = findEntityInReport(entMapB, primaryEntityIdA || '', primaryEntNameA);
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
            sourceReportId = targetReportId;
            targetReportIdCol = bReportId;
          } else if (isBSupplierOfA) {
            finalRelType = 'supplier';
            finalRelKey = '供销渠道';
            sourceReportId = bReportId;
            targetReportIdCol = targetReportId;
          }
        }
      }

      // 优先级 3: 涉及关系 (mention) — 必须同国家；仅互提主体或共享共同渠道（去掉共享产品大类等无关实体共现）
      if (!finalRelType && inSameMarket) {
        const mentionsEachOther =
          Boolean((bPrimaryId || bPrimaryName) && findEntityInReport(currentEntMap, bPrimaryId || '', bPrimaryName) !== null) ||
          Boolean((primaryEntityIdA || primaryEntNameA) && findEntityInReport(entMapB, primaryEntityIdA || '', primaryEntNameA) !== null);

        const hasSharedChannel = Array.from(currentEntMap.entries()).some(([entIdA, dataA]) => {
          if (dataA.role === 'channel' && entIdA !== primaryEntityIdA && entIdA !== bPrimaryId) {
            const dataB = entMapB.get(entIdA);
            return Boolean(dataB && dataB.role === 'channel');
          }
          return false;
        });

        if (mentionsEachOther || hasSharedChannel) {
          finalRelType = 'mention';
          finalRelKey = '涉及关系';
          if (targetReportId > bReportId) {
            sourceReportId = bReportId;
            targetReportIdCol = targetReportId;
          }
        }
      }
    }

    // 如果生成了有效的关系，写入数据库 relations 表
    if (finalRelType) {
      let relationMarketRegion: string;
      if (commonCountries.length > 0) {
        relationMarketRegion = commonCountries.join(', ');
      } else {
        const combinedCountries = Array.from(
          new Set([
            ...extractSpecificCountries(targetMarketRegion, resolvedTargetCountries),
            ...extractSpecificCountries(bMarketRegion, bCountries)
          ])
        );
        relationMarketRegion = combinedCountries.length > 0 ? combinedCountries.join(', ') : '跨国';
      }

      await dbClient.query(
        `INSERT INTO relations (report_id_a, report_id_b, relation_key, market_region, relation_type)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (report_id_a, report_id_b, relation_key) DO UPDATE SET relation_type = EXCLUDED.relation_type, market_region = EXCLUDED.market_region`,
        [sourceReportId, targetReportIdCol, finalRelKey, relationMarketRegion, finalRelType]
      );
    }
  }
}

/**
 * 全量重算图谱中所有报告的关系
 */
export async function recalculateAllRelations(dbClient: PoolClient): Promise<{ totalReports: number; totalRelations: number }> {
  try {
    // 1. 清空 relations 表
    await dbClient.query('TRUNCATE TABLE relations');

    // 2. 获取所有报告及其规范国家
    const reportsRes = await dbClient.query(
      `SELECT r.id, r.category, r.market_region, r.primary_entity_id, e.canonical_name AS primary_name,
              COALESCE((
                SELECT ARRAY_AGG(c.name)
                FROM report_countries rc
                JOIN countries c ON rc.country_id = c.id
                WHERE rc.report_id = r.id
              ), ARRAY[]::text[]) AS countries
       FROM reports r
       LEFT JOIN entities e ON r.primary_entity_id = e.id`
    );

    const reports = reportsRes.rows;
    if (reports.length === 0) {
      return { totalReports: 0, totalRelations: 0 };
    }

    const reportIds = reports.map(r => r.id);

    // 3. 一次性获取所有报告实体
    const entsRes = await dbClient.query(
      `SELECT re.report_id, re.entity_id, re.role, e.canonical_name, e.entity_type
       FROM report_entities re
       JOIN entities e ON re.entity_id = e.id
       WHERE re.report_id = ANY($1)`,
      [reportIds]
    );

    const allEntsMap = new Map<string, Map<string, ReportEntityItem>>();
    for (const row of entsRes.rows) {
      if (!allEntsMap.has(row.report_id)) {
        allEntsMap.set(row.report_id, new Map());
      }
      allEntsMap.get(row.report_id)!.set(row.entity_id, {
        role: row.role,
        canonical_name: row.canonical_name,
        entity_type: row.entity_type
      });
    }

    // 4. 依次调用计算
    for (const rep of reports) {
      const currentEntMap = allEntsMap.get(rep.id) || new Map();
      const primaryName = rep.primary_name ? rep.primary_name.toLowerCase().trim() : '';
      const repCountries: string[] = Array.isArray(rep.countries) ? rep.countries : [];

      await computeRelationsForReport(
        rep.id,
        rep.category || 'customer',
        rep.market_region || '',
        currentEntMap,
        primaryName,
        rep.primary_entity_id,
        dbClient,
        repCountries
      );
    }

    // 5. 统计总数
    const countRes = await dbClient.query('SELECT COUNT(*)::int as count FROM relations');
    const totalRelations = countRes.rows[0].count;

    return { totalReports: reports.length, totalRelations };
  } catch (err) {
    throw err;
  }
}
