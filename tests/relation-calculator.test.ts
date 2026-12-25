import { describe, it, expect } from 'vitest';
import {
  isSameMarket,
  computeRelationsForReport,
  recalculateAllRelations,
  ReportEntityItem,
} from '../lib/relation-calculator';

interface MockReport {
  id: string;
  title: string;
  category: 'customer' | 'product';
  market_region: string | null;
  countries?: string[];
  primary_entity_id: string | null;
  primary_name: string | null;
  entities: Array<{
    entity_id: string;
    role: string;
    canonical_name: string;
    entity_type?: string;
  }>;
}

interface InsertedRelation {
  report_id_a: string;
  report_id_b: string;
  relation_key: string;
  market_region: string;
  relation_type: string;
}

/**
 * 内存级 PoolClient 替身：严格模拟 computeRelationsForReport 所需的 SQL 查询与写入，
 * 以便在不依赖外部 PostgreSQL 的情况下验证真实算法行为。
 */
function createMockDbClient(reports: MockReport[]) {
  const inserted: InsertedRelation[] = [];

  const query = async (sql: string, params: any[] = []) => {
    const normalized = sql.replace(/\s+/g, ' ').trim();

    if (normalized.startsWith('DELETE FROM relations')) {
      return { rows: [] };
    }

    // 查询当前报告的 report_countries（新逻辑会读取）
    if (normalized.includes('FROM report_countries') && normalized.includes('WHERE rc.report_id = $1')) {
      const targetId = params[0];
      const rep = reports.find(r => r.id === targetId);
      return {
        rows: (rep?.countries || []).map(name => ({ name })),
      };
    }

    // 查询其它报告列表（兼容包含或不包含 report_countries 子查询）
    if (normalized.includes('FROM reports r') && normalized.includes('WHERE r.id != $1')) {
      const targetId = params[0];
      return {
        rows: reports
          .filter(r => r.id !== targetId)
          .map(r => ({
            b_report_id: r.id,
            b_title: r.title,
            b_category: r.category,
            b_market_region: r.market_region,
            b_countries: r.countries || [],
            b_primary_id: r.primary_entity_id,
            b_primary_name: r.primary_name,
          })),
      };
    }

    // 查询其它报告的所有实体
    if (normalized.includes('FROM report_entities re') && normalized.includes('WHERE re.report_id = ANY($1)')) {
      const ids: string[] = params[0] || [];
      const rows: any[] = [];
      for (const rep of reports) {
        if (ids.includes(rep.id)) {
          for (const ent of rep.entities) {
            rows.push({
              report_id: rep.id,
              entity_id: ent.entity_id,
              role: ent.role,
              canonical_name: ent.canonical_name,
              entity_type: ent.entity_type || 'company',
            });
          }
        }
      }
      return { rows };
    }

    // 写入 relations 表（兼容单条 VALUES 与 UNNEST 批量数组写入）
    if (normalized.startsWith('INSERT INTO relations')) {
      if (Array.isArray(params[0])) {
        const [colA, colB, colKey, colRegion, colType] = params;
        for (let i = 0; i < colA.length; i++) {
          inserted.push({
            report_id_a: colA[i],
            report_id_b: colB[i],
            relation_key: colKey[i],
            market_region: colRegion[i],
            relation_type: colType[i],
          });
        }
      } else {
        inserted.push({
          report_id_a: params[0],
          report_id_b: params[1],
          relation_key: params[2],
          market_region: params[3],
          relation_type: params[4],
        });
      }
      return { rows: [] };
    }

    throw new Error(`Unexpected SQL in mock dbClient: ${normalized}`);
  };

  return {
    dbClient: { query } as any,
    inserted,
  };
}

function toEntMap(rep: MockReport): Map<string, ReportEntityItem> {
  const m = new Map<string, ReportEntityItem>();
  for (const e of rep.entities) {
    m.set(e.entity_id, {
      role: e.role,
      canonical_name: e.canonical_name,
      entity_type: e.entity_type,
    });
  }
  return m;
}

async function runForPair(repA: MockReport, repB: MockReport): Promise<InsertedRelation[]> {
  const { dbClient, inserted } = createMockDbClient([repA, repB]);
  await computeRelationsForReport(
    repA.id,
    repA.category,
    repA.market_region,
    toEntMap(repA),
    (repA.primary_name || '').toLowerCase().trim(),
    repA.primary_entity_id,
    dbClient
  );
  return inserted;
}

describe('isSameMarket - 严格具体国家交集（剔除全球与大洲）', () => {
  it('具体国家有交集时返回 true', () => {
    expect(isSameMarket('德国, 奥地利', '德国')).toBe(true);
    expect(isSameMarket('美国/加拿大', '加拿大')).toBe(true);
  });

  it('具体国家无交集时返回 false', () => {
    expect(isSameMarket('德国', '美国')).toBe(false);
    expect(isSameMarket('德国, 奥地利', '法国, 意大利')).toBe(false);
  });

  it('去掉全球通配：任意一方或双方为全球/空值时返回 false', () => {
    expect(isSameMarket('全球', '德国')).toBe(false);
    expect(isSameMarket('德国', '全球')).toBe(false);
    expect(isSameMarket('全球', '全球')).toBe(false);
    expect(isSameMarket('Global', '美国')).toBe(false);
    expect(isSameMarket(null, '德国')).toBe(false);
    expect(isSameMarket('', '')).toBe(false);
  });

  it('只标了大洲/大区词时视为无具体国家，返回 false', () => {
    expect(isSameMarket('欧洲', '欧洲')).toBe(false);
    expect(isSameMarket('北美', '北美')).toBe(false);
    expect(isSameMarket('欧美', '欧美')).toBe(false);
    expect(isSameMarket('德国, 欧洲', '欧洲')).toBe(false);
    expect(isSameMarket('Europe', 'Europe')).toBe(false);
  });

  it('英文常见国家名应归一化并与中文国家匹配', () => {
    expect(isSameMarket('Germany', '德国')).toBe(true);
    expect(isSameMarket('United States', '美国')).toBe(true);
    expect(isSameMarket('UK', '英国')).toBe(true);
  });

  it('具体国家“南非”不应被误当成大洲词过滤掉', () => {
    expect(isSameMarket('南非', '南非')).toBe(true);
  });
});

describe('computeRelationsForReport - 公司 vs 公司', () => {
  it('同业竞争（competitor）：同国家互标竞品应生成 competitor', async () => {
    const repA: MockReport = {
      id: 'rep-a',
      title: 'Alpha GmbH',
      category: 'customer',
      market_region: '德国',
      primary_entity_id: 'ent-a',
      primary_name: 'Alpha GmbH',
      entities: [
        { entity_id: 'ent-a', role: 'primary', canonical_name: 'Alpha GmbH', entity_type: 'company' },
        { entity_id: 'ent-b', role: 'competitor', canonical_name: 'Beta GmbH', entity_type: 'competitor' },
      ],
    };
    const repB: MockReport = {
      id: 'rep-b',
      title: 'Beta GmbH',
      category: 'customer',
      market_region: '德国, 瑞士',
      primary_entity_id: 'ent-b',
      primary_name: 'Beta GmbH',
      entities: [
        { entity_id: 'ent-b', role: 'primary', canonical_name: 'Beta GmbH', entity_type: 'company' },
      ],
    };

    const res = await runForPair(repA, repB);
    expect(res).toHaveLength(1);
    expect(res[0].relation_type).toBe('competitor');
    expect(res[0].market_region).toBe('德国');
  });

  it('同业竞争（competitor）：不同国家或一方为全球时不应生成竞争连线', async () => {
    const repA: MockReport = {
      id: 'rep-a',
      title: 'Alpha DE',
      category: 'customer',
      market_region: '德国',
      primary_entity_id: 'ent-a',
      primary_name: 'Alpha DE',
      entities: [
        { entity_id: 'ent-a', role: 'primary', canonical_name: 'Alpha DE', entity_type: 'company' },
        { entity_id: 'ent-b', role: 'competitor', canonical_name: 'Beta US', entity_type: 'competitor' },
      ],
    };
    const repB: MockReport = {
      id: 'rep-b',
      title: 'Beta US',
      category: 'customer',
      market_region: '美国',
      primary_entity_id: 'ent-b',
      primary_name: 'Beta US',
      entities: [
        { entity_id: 'ent-b', role: 'primary', canonical_name: 'Beta US', entity_type: 'company' },
      ],
    };
    const repGlobal: MockReport = {
      ...repB,
      id: 'rep-g',
      market_region: '全球',
    };

    expect(await runForPair(repA, repB)).toHaveLength(0);
    expect(await runForPair(repA, repGlobal)).toHaveLength(0);
  });

  it('供销关系（supplier 选项 B）：显式标注 supplier/customer 时允许跨国连线', async () => {
    const factoryCN: MockReport = {
      id: 'rep-cn',
      title: 'Shenzhen Lamp Factory',
      category: 'customer',
      market_region: '中国',
      primary_entity_id: 'ent-cn',
      primary_name: 'Shenzhen Lamp Factory',
      entities: [
        { entity_id: 'ent-cn', role: 'primary', canonical_name: 'Shenzhen Lamp Factory', entity_type: 'company' },
        { entity_id: 'ent-us', role: 'customer', canonical_name: 'Walmart', entity_type: 'company' },
      ],
    };
    const retailerUS: MockReport = {
      id: 'rep-us',
      title: 'Walmart',
      category: 'customer',
      market_region: '美国',
      primary_entity_id: 'ent-us',
      primary_name: 'Walmart',
      entities: [
        { entity_id: 'ent-us', role: 'primary', canonical_name: 'Walmart', entity_type: 'company' },
      ],
    };

    const res = await runForPair(factoryCN, retailerUS);
    expect(res).toHaveLength(1);
    expect(res[0].relation_type).toBe('supplier');
    expect(res[0].report_id_a).toBe('rep-cn');
    expect(res[0].report_id_b).toBe('rep-us');
  });

  it('供销关系（supplier 选项 B）：仅通过 channel 推导的零售供销必须同国家', async () => {
    const brandDE: MockReport = {
      id: 'rep-brand-de',
      title: 'Brand DE',
      category: 'customer',
      market_region: '德国',
      primary_entity_id: 'ent-brand',
      primary_name: 'Brand DE',
      entities: [
        { entity_id: 'ent-brand', role: 'primary', canonical_name: 'Brand DE', entity_type: 'company' },
        { entity_id: 'ent-walmart', role: 'channel', canonical_name: 'Walmart', entity_type: 'channel' },
      ],
    };
    const walmartUS: MockReport = {
      id: 'rep-walmart-us',
      title: 'Walmart US',
      category: 'customer',
      market_region: '美国',
      primary_entity_id: 'ent-walmart',
      primary_name: 'Walmart',
      entities: [
        { entity_id: 'ent-walmart', role: 'primary', canonical_name: 'Walmart', entity_type: 'company' },
      ],
    };
    const walmartDE: MockReport = {
      ...walmartUS,
      id: 'rep-walmart-de',
      market_region: '德国',
    };

    expect(await runForPair(brandDE, walmartUS)).toHaveLength(0);
    const sameCountryRes = await runForPair(brandDE, walmartDE);
    expect(sameCountryRes).toHaveLength(1);
    expect(sameCountryRes[0].relation_type).toBe('supplier');
    expect(sameCountryRes[0].report_id_a).toBe('rep-brand-de');
    expect(sameCountryRes[0].report_id_b).toBe('rep-walmart-de');
  });

  it('涉及关系（mention）：同国家仅共享产品大类时不再生成连线', async () => {
    const repA: MockReport = {
      id: 'rep-a',
      title: 'Company A',
      category: 'customer',
      market_region: '德国',
      primary_entity_id: 'ent-a',
      primary_name: 'Company A',
      entities: [
        { entity_id: 'ent-a', role: 'primary', canonical_name: 'Company A', entity_type: 'company' },
        { entity_id: 'ent-prod', role: 'product', canonical_name: '灯具照明', entity_type: 'product' },
      ],
    };
    const repB: MockReport = {
      id: 'rep-b',
      title: 'Company B',
      category: 'customer',
      market_region: '德国',
      primary_entity_id: 'ent-b',
      primary_name: 'Company B',
      entities: [
        { entity_id: 'ent-b', role: 'primary', canonical_name: 'Company B', entity_type: 'company' },
        { entity_id: 'ent-prod', role: 'product', canonical_name: '灯具照明', entity_type: 'product' },
      ],
    };

    expect(await runForPair(repA, repB)).toHaveLength(0);
  });

  it('涉及关系（mention）：同国家共享共同渠道时保留 mention 连线，不同国家或全球不生成', async () => {
    const repA: MockReport = {
      id: 'rep-a',
      title: 'Company A',
      category: 'customer',
      market_region: '德国',
      primary_entity_id: 'ent-a',
      primary_name: 'Company A',
      entities: [
        { entity_id: 'ent-a', role: 'primary', canonical_name: 'Company A', entity_type: 'company' },
        { entity_id: 'ent-prod-a', role: 'product', canonical_name: '灯具照明', entity_type: 'product' },
        { entity_id: 'ent-chan', role: 'channel', canonical_name: 'OBI', entity_type: 'channel' },
      ],
    };
    const repBSame: MockReport = {
      id: 'rep-b',
      title: 'Company B',
      category: 'customer',
      market_region: '德国',
      primary_entity_id: 'ent-b',
      primary_name: 'Company B',
      entities: [
        { entity_id: 'ent-b', role: 'primary', canonical_name: 'Company B', entity_type: 'company' },
        { entity_id: 'ent-prod-b', role: 'product', canonical_name: '五金工具', entity_type: 'product' },
        { entity_id: 'ent-chan', role: 'channel', canonical_name: 'OBI', entity_type: 'channel' },
      ],
    };
    const repBDiff: MockReport = { ...repBSame, id: 'rep-b-fr', market_region: '法国' };
    const repBGlobal: MockReport = { ...repBSame, id: 'rep-b-gl', market_region: '全球' };

    const sameRes = await runForPair(repA, repBSame);
    expect(sameRes).toHaveLength(1);
    expect(sameRes[0].relation_type).toBe('mention');
    expect(sameRes[0].market_region).toBe('德国');

    expect(await runForPair(repA, repBDiff)).toHaveLength(0);
    expect(await runForPair(repA, repBGlobal)).toHaveLength(0);
  });

  it('涉及关系（mention）：禁止短名子串误匹配（如 DM 不应误命中 Admin Corp）', async () => {
    const repDM: MockReport = {
      id: 'rep-dm',
      title: 'DM',
      category: 'customer',
      market_region: '德国',
      primary_entity_id: 'ent-dm',
      primary_name: 'DM',
      entities: [
        { entity_id: 'ent-dm', role: 'primary', canonical_name: 'DM', entity_type: 'company' },
      ],
    };
    const repOther: MockReport = {
      id: 'rep-other',
      title: 'Other DE',
      category: 'customer',
      market_region: '德国',
      primary_entity_id: 'ent-other',
      primary_name: 'Other DE',
      entities: [
        { entity_id: 'ent-other', role: 'primary', canonical_name: 'Other DE', entity_type: 'company' },
        { entity_id: 'ent-admin', role: 'mentioned', canonical_name: 'Admin Corp', entity_type: 'company' },
      ],
    };

    expect(await runForPair(repDM, repOther)).toHaveLength(0);
  });
});

describe('computeRelationsForReport - 公司 vs 品类 & 品类 vs 品类', () => {
  it('经营关系（operation）：同国家生效，全球/大洲不生效', async () => {
    const repCust: MockReport = {
      id: 'rep-cust',
      title: 'OBI',
      category: 'customer',
      market_region: '德国',
      primary_entity_id: 'ent-obi',
      primary_name: 'OBI',
      entities: [
        { entity_id: 'ent-obi', role: 'primary', canonical_name: 'OBI', entity_type: 'company' },
      ],
    };
    const repProdDE: MockReport = {
      id: 'rep-prod-de',
      title: '德国五金品类',
      category: 'product',
      market_region: '德国',
      primary_entity_id: 'ent-hw',
      primary_name: '五金工具',
      entities: [
        { entity_id: 'ent-hw', role: 'primary', canonical_name: '五金工具', entity_type: 'product' },
        { entity_id: 'ent-obi', role: 'channel', canonical_name: 'OBI', entity_type: 'channel' },
      ],
    };
    const repProdGlobal: MockReport = { ...repProdDE, id: 'rep-prod-gl', market_region: '全球' };
    const repProdEU: MockReport = { ...repProdDE, id: 'rep-prod-eu', market_region: '欧洲' };

    const res = await runForPair(repCust, repProdDE);
    expect(res).toHaveLength(1);
    expect(res[0].relation_type).toBe('operation');
    expect(res[0].report_id_a).toBe('rep-cust');
    expect(res[0].report_id_b).toBe('rep-prod-de');

    expect(await runForPair(repCust, repProdGlobal)).toHaveLength(0);
    expect(await runForPair(repCust, repProdEU)).toHaveLength(0);
  });

  it('公司 vs 品类的涉及关系（mention）：禁止短产品名子串误连', async () => {
    const repCust: MockReport = {
      id: 'rep-cust',
      title: 'LightCo',
      category: 'customer',
      market_region: '美国',
      primary_entity_id: 'ent-light',
      primary_name: 'LightCo',
      entities: [
        { entity_id: 'ent-light', role: 'primary', canonical_name: 'LightCo', entity_type: 'company' },
        { entity_id: 'ent-led', role: 'product', canonical_name: 'LED', entity_type: 'product' },
      ],
    };
    const repProd: MockReport = {
      id: 'rep-prod',
      title: '美国家具',
      category: 'product',
      market_region: '美国',
      primary_entity_id: 'ent-furn',
      primary_name: '家具',
      entities: [
        { entity_id: 'ent-furn', role: 'primary', canonical_name: '家具', entity_type: 'product' },
        { entity_id: 'ent-detail', role: 'mentioned', canonical_name: 'Detailed Study', entity_type: 'product' },
      ],
    };

    expect(await runForPair(repCust, repProd)).toHaveLength(0);
  });

  it('支持通过 report_countries 关联表补充具体国家（即使 market_region 为全球）', async () => {
    const repA: MockReport = {
      id: 'rep-a',
      title: 'Alpha',
      category: 'customer',
      market_region: '全球',
      countries: ['德国'],
      primary_entity_id: 'ent-a',
      primary_name: 'Alpha',
      entities: [
        { entity_id: 'ent-a', role: 'primary', canonical_name: 'Alpha', entity_type: 'company' },
        { entity_id: 'ent-b', role: 'competitor', canonical_name: 'Beta', entity_type: 'competitor' },
      ],
    };
    const repB: MockReport = {
      id: 'rep-b',
      title: 'Beta',
      category: 'customer',
      market_region: '德国',
      countries: ['德国'],
      primary_entity_id: 'ent-b',
      primary_name: 'Beta',
      entities: [
        { entity_id: 'ent-b', role: 'primary', canonical_name: 'Beta', entity_type: 'company' },
      ],
    };

    const res = await runForPair(repA, repB);
    expect(res).toHaveLength(1);
    expect(res[0].relation_type).toBe('competitor');
    expect(res[0].market_region).toBe('德国');
  });

  it('公司 vs 公司：同国家互提主体生成 mention，仅共享竞品不生成 mention', async () => {
    const repA: MockReport = {
      id: 'rep-a',
      title: 'Company A',
      category: 'customer',
      market_region: '英国',
      primary_entity_id: 'ent-a',
      primary_name: 'Company A',
      entities: [
        { entity_id: 'ent-a', role: 'primary', canonical_name: 'Company A', entity_type: 'company' },
        { entity_id: 'ent-b', role: 'mentioned', canonical_name: 'Company B', entity_type: 'company' },
      ],
    };
    const repB: MockReport = {
      id: 'rep-b',
      title: 'Company B',
      category: 'customer',
      market_region: '英国',
      primary_entity_id: 'ent-b',
      primary_name: 'Company B',
      entities: [
        { entity_id: 'ent-b', role: 'primary', canonical_name: 'Company B', entity_type: 'company' },
      ],
    };
    const mentionRes = await runForPair(repA, repB);
    expect(mentionRes).toHaveLength(1);
    expect(mentionRes[0].relation_type).toBe('mention');

    // 仅共享同一个竞品（未互提、无共同渠道）不应生成 mention
    const repC: MockReport = {
      id: 'rep-c',
      title: 'Company C',
      category: 'customer',
      market_region: '英国',
      primary_entity_id: 'ent-c',
      primary_name: 'Company C',
      entities: [
        { entity_id: 'ent-c', role: 'primary', canonical_name: 'Company C', entity_type: 'company' },
        { entity_id: 'ent-x', role: 'competitor', canonical_name: 'Big Rival', entity_type: 'competitor' },
      ],
    };
    const repD: MockReport = {
      id: 'rep-d',
      title: 'Company D',
      category: 'customer',
      market_region: '英国',
      primary_entity_id: 'ent-d',
      primary_name: 'Company D',
      entities: [
        { entity_id: 'ent-d', role: 'primary', canonical_name: 'Company D', entity_type: 'company' },
        { entity_id: 'ent-x', role: 'competitor', canonical_name: 'Big Rival', entity_type: 'competitor' },
      ],
    };
    expect(await runForPair(repC, repD)).toHaveLength(0);
  });

  it('品类 vs 品类：同国家共享渠道/公司（含缺失 entity_type）生成 mention，全球/跨国不生成', async () => {
    const prodA: MockReport = {
      id: 'prod-a',
      title: '德国照明品类',
      category: 'product',
      market_region: '德国',
      primary_entity_id: 'ent-p1',
      primary_name: '照明',
      entities: [
        { entity_id: 'ent-p1', role: 'primary', canonical_name: '照明', entity_type: 'product' },
        { entity_id: 'ent-obi', role: 'channel', canonical_name: 'OBI' }, // 故意不传 entity_type
      ],
    };
    const prodBSame: MockReport = {
      id: 'prod-b',
      title: '德国五金品类',
      category: 'product',
      market_region: '德国',
      primary_entity_id: 'ent-p2',
      primary_name: '五金',
      entities: [
        { entity_id: 'ent-p2', role: 'primary', canonical_name: '五金', entity_type: 'product' },
        { entity_id: 'ent-obi', role: 'channel', canonical_name: 'OBI', entity_type: 'channel' },
      ],
    };
    const prodBGlobal: MockReport = { ...prodBSame, id: 'prod-gl', market_region: '全球' };

    const res = await runForPair(prodA, prodBSame);
    expect(res).toHaveLength(1);
    expect(res[0].relation_type).toBe('mention');
    expect(res[0].market_region).toBe('德国');

    expect(await runForPair(prodA, prodBGlobal)).toHaveLength(0);
  });

  it('供销关系（supplier 选项 B）：双方均为全球/大洲时，显式 supplier/customer 仍允许连线并标记跨国', async () => {
    const repA: MockReport = {
      id: 'rep-a',
      title: 'Factory Global',
      category: 'customer',
      market_region: '全球',
      primary_entity_id: 'ent-a',
      primary_name: 'Factory Global',
      entities: [
        { entity_id: 'ent-a', role: 'primary', canonical_name: 'Factory Global', entity_type: 'company' },
        { entity_id: 'ent-b', role: 'customer', canonical_name: 'Buyer EU', entity_type: 'company' },
      ],
    };
    const repB: MockReport = {
      id: 'rep-b',
      title: 'Buyer EU',
      category: 'customer',
      market_region: '欧洲',
      primary_entity_id: 'ent-b',
      primary_name: 'Buyer EU',
      entities: [
        { entity_id: 'ent-b', role: 'primary', canonical_name: 'Buyer EU', entity_type: 'company' },
      ],
    };

    const res = await runForPair(repA, repB);
    expect(res).toHaveLength(1);
    expect(res[0].relation_type).toBe('supplier');
    expect(res[0].market_region).toBe('跨国');
  });
});

describe('recalculateAllRelations - 内存批算与批量写入性能及正确性', () => {
  it('全量重算应只查一次全库数据并批量写入，避免 N+1 查询与逐条 INSERT', async () => {
    const reports: MockReport[] = [
      {
        id: 'r1',
        title: 'Alpha DE',
        category: 'customer',
        market_region: '德国',
        countries: ['德国'],
        primary_entity_id: 'e1',
        primary_name: 'Alpha DE',
        entities: [
          { entity_id: 'e1', role: 'primary', canonical_name: 'Alpha DE', entity_type: 'company' },
          { entity_id: 'e2', role: 'competitor', canonical_name: 'Beta DE', entity_type: 'competitor' },
          { entity_id: 'e-chan', role: 'channel', canonical_name: 'OBI', entity_type: 'channel' },
        ],
      },
      {
        id: 'r2',
        title: 'Beta DE',
        category: 'customer',
        market_region: '德国',
        countries: ['德国'],
        primary_entity_id: 'e2',
        primary_name: 'Beta DE',
        entities: [
          { entity_id: 'e2', role: 'primary', canonical_name: 'Beta DE', entity_type: 'company' },
          { entity_id: 'e-chan', role: 'channel', canonical_name: 'OBI', entity_type: 'channel' },
        ],
      },
      {
        id: 'r3',
        title: 'CN Factory',
        category: 'customer',
        market_region: '中国',
        countries: ['中国'],
        primary_entity_id: 'e3',
        primary_name: 'CN Factory',
        entities: [
          { entity_id: 'e3', role: 'primary', canonical_name: 'CN Factory', entity_type: 'company' },
          { entity_id: 'e1', role: 'customer', canonical_name: 'Alpha DE', entity_type: 'company' },
        ],
      },
      {
        id: 'r4',
        title: 'Global No Country',
        category: 'customer',
        market_region: '全球',
        countries: [],
        primary_entity_id: 'e4',
        primary_name: 'Global No Country',
        entities: [
          { entity_id: 'e4', role: 'primary', canonical_name: 'Global No Country', entity_type: 'company' },
          { entity_id: 'e-chan', role: 'channel', canonical_name: 'OBI', entity_type: 'channel' },
        ],
      },
      {
        id: 'r5',
        title: '德国五金品类',
        category: 'product',
        market_region: '德国',
        countries: ['德国'],
        primary_entity_id: 'e-prod',
        primary_name: '五金工具',
        entities: [
          { entity_id: 'e-prod', role: 'primary', canonical_name: '五金工具', entity_type: 'product' },
          { entity_id: 'e1', role: 'supplier', canonical_name: 'Alpha DE', entity_type: 'company' },
        ],
      },
    ];

    let totalQueryCalls = 0;
    let insertQueryCalls = 0;
    const insertedRows: InsertedRelation[] = [];

    const dbClient = {
      query: async (sql: string, params: any[] = []) => {
        totalQueryCalls++;
        const norm = sql.replace(/\s+/g, ' ').trim();

        if (norm === 'BEGIN' || norm === 'COMMIT' || norm === 'ROLLBACK') {
          return { rows: [] };
        }
        if (norm.startsWith('TRUNCATE TABLE relations')) {
          insertedRows.length = 0;
          return { rows: [] };
        }
        if (norm.startsWith('DELETE FROM relations')) {
          return { rows: [] };
        }
        if (norm.includes('FROM reports r') && !norm.includes('WHERE r.id != $1')) {
          return {
            rows: reports.map(r => ({
              id: r.id,
              category: r.category,
              market_region: r.market_region,
              primary_entity_id: r.primary_entity_id,
              primary_name: r.primary_name,
              countries: r.countries || [],
            })),
          };
        }
        if (norm.includes('FROM reports r') && norm.includes('WHERE r.id != $1')) {
          const targetId = params[0];
          return {
            rows: reports
              .filter(r => r.id !== targetId)
              .map(r => ({
                b_report_id: r.id,
                b_title: r.title,
                b_category: r.category,
                b_market_region: r.market_region,
                b_countries: r.countries || [],
                b_primary_id: r.primary_entity_id,
                b_primary_name: r.primary_name,
              })),
          };
        }
        if (norm.includes('FROM report_countries rc')) {
          const rows: any[] = [];
          for (const r of reports) {
            for (const c of r.countries || []) {
              rows.push({ report_id: r.id, name: c });
            }
          }
          return { rows };
        }
        if (norm.includes('FROM report_entities re')) {
          const ids: string[] = params[0] || [];
          const rows: any[] = [];
          for (const r of reports) {
            if (ids.length === 0 || ids.includes(r.id)) {
              for (const ent of r.entities) {
                rows.push({
                  report_id: r.id,
                  entity_id: ent.entity_id,
                  role: ent.role,
                  canonical_name: ent.canonical_name,
                  entity_type: ent.entity_type || 'company',
                });
              }
            }
          }
          return { rows };
        }
        if (norm.startsWith('INSERT INTO relations')) {
          insertQueryCalls++;
          if (Array.isArray(params[0])) {
            const [colA, colB, colKey, colRegion, colType] = params;
            for (let i = 0; i < colA.length; i++) {
              insertedRows.push({
                report_id_a: colA[i],
                report_id_b: colB[i],
                relation_key: colKey[i],
                market_region: colRegion[i],
                relation_type: colType[i],
              });
            }
          } else {
            for (let i = 0; i < params.length; i += 5) {
              insertedRows.push({
                report_id_a: params[i],
                report_id_b: params[i + 1],
                relation_key: params[i + 2],
                market_region: params[i + 3],
                relation_type: params[i + 4],
              });
            }
          }
          return { rows: [] };
        }
        if (norm.startsWith('SELECT COUNT')) {
          return { rows: [{ count: insertedRows.length }] };
        }
        throw new Error(`Unexpected SQL in recalculateAllRelations mock: ${norm}`);
      },
    } as any;

    const result = await recalculateAllRelations(dbClient);

    expect(result.totalReports).toBe(5);
    // 期望生成 3 条准确连线：r1-r2 competitor、r3->r1 跨国显式 supplier、r1->r5 operation；r4(全球) 0 条
    expect(result.totalRelations).toBe(3);
    expect(insertedRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ report_id_a: 'r1', report_id_b: 'r2', relation_type: 'competitor', market_region: '德国' }),
        expect.objectContaining({ report_id_a: 'r3', report_id_b: 'r1', relation_type: 'supplier' }),
        expect.objectContaining({ report_id_a: 'r1', report_id_b: 'r5', relation_type: 'operation', market_region: '德国' }),
      ])
    );

    // 关键性能断言：全量重算必须是常量级 SQL 次数（<= 10 次），且批量 INSERT（仅 1 次）
    expect(insertQueryCalls).toBe(1);
    expect(totalQueryCalls).toBeLessThanOrEqual(10);
  });

  it('20,000 篇报告规模下，倒排索引批算应在 2 秒内完成内存计算与分批入库', async () => {
    const N = 20000;
    const countryPool = ['德国', '美国', '英国', '法国', '意大利', '西班牙', '日本', '韩国', '澳大利亚', '加拿大'];
    const rawReports: any[] = [];
    const rawCountries: any[] = [];
    const rawEntities: any[] = [];

    for (let i = 0; i < N; i++) {
      const id = `rep-${i}`;
      const entId = `ent-${i}`;
      const country = countryPool[i % countryPool.length];
      rawReports.push({
        id,
        category: 'customer',
        market_region: country,
        primary_entity_id: entId,
        primary_name: `Company ${i}`,
      });
      rawCountries.push({ report_id: id, name: country });
      rawEntities.push({
        report_id: id,
        entity_id: entId,
        role: 'primary',
        canonical_name: `Company ${i}`,
        entity_type: 'company',
      });
      // 每 10 篇共享 1 个同国小渠道（产生可控真实渠道边），且每隔 1 篇互标竞品
      const chanBucket = Math.floor(i / 50);
      rawEntities.push({
        report_id: id,
        entity_id: `chan-${chanBucket}`,
        role: 'channel',
        canonical_name: `Channel ${chanBucket}`,
        entity_type: 'channel',
      });
      if (i + 10 < N) {
        rawEntities.push({
          report_id: id,
          entity_id: `ent-${i + 10}`,
          role: 'competitor',
          canonical_name: `Company ${i + 10}`,
          entity_type: 'competitor',
        });
      }
    }

    let insertBatches = 0;
    const dbClient = {
      query: async (sql: string) => {
        const norm = sql.replace(/\s+/g, ' ').trim();
        if (norm.includes('FROM reports r')) return { rows: rawReports };
        if (norm.includes('FROM report_countries rc')) return { rows: rawCountries };
        if (norm.includes('FROM report_entities re')) return { rows: rawEntities };
        if (norm.startsWith('INSERT INTO relations')) {
          insertBatches++;
          return { rows: [] };
        }
        return { rows: [] };
      },
    } as any;

    const start = Date.now();
    const res = await recalculateAllRelations(dbClient);
    const elapsedMs = Date.now() - start;

    expect(res.totalReports).toBe(N);
    expect(res.totalRelations).toBeGreaterThan(20000);
    expect(insertBatches).toBeGreaterThanOrEqual(4);
    expect(elapsedMs).toBeLessThan(2000);
  });
});
