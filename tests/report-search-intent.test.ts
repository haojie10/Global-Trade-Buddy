import { describe, it, expect } from 'vitest';
import {
  decodeHtmlEntities,
  escapeRegex,
  normalizeCompact,
  parseSearchIntent,
  scoreLocalReportMatch,
} from '../lib/report-search-intent';

describe('搜索基础工具函数', () => {
  it('正确解码常见 HTML 实体', () => {
    expect(decodeHtmlEntities('美国 Costco 台灯（Table &amp; Desk Lamps）')).toBe('美国 Costco 台灯（Table & Desk Lamps）');
    expect(decodeHtmlEntities('英国 Sainsbury&#x27;s 台灯品类')).toBe("英国 Sainsbury's 台灯品类");
    expect(decodeHtmlEntities('A &lt;B&gt; &quot;C&quot; &#39;D&#39;')).toBe('A <B> "C" \'D\'');
  });

  it('安全转义正则元字符与紧凑归一化', () => {
    expect(escapeRegex('B&M (UK) + Co.')).toBe('B&M \\(UK\\) \\+ Co\\.');
    expect(normalizeCompact('Home Depot')).toBe('homedepot');
    expect(normalizeCompact('Wal-Mart')).toBe('walmart');
    expect(normalizeCompact("Sainsbury's")).toBe('sainsburys');
  });
});

describe('搜索意图识别与分词 (parseSearchIntent)', () => {
  it('纯产品词触发产品意图隔离（自动锁定 product）', () => {
    const intent = parseSearchIntent('台灯');
    expect(intent.autoCategoryLock).toBe('product');
    expect(intent.tokens).toHaveLength(1);
    expect(intent.tokens[0].kind).toBe('product');
    expect(intent.tokens[0].negativePhrases).toContain('舞台灯光');
  });

  it('地区 + 产品多词组合触发产品意图隔离并识别地区 token', () => {
    const intent = parseSearchIntent('美国 台灯');
    expect(intent.autoCategoryLock).toBe('product');
    expect(intent.tokens).toHaveLength(2);
    expect(intent.tokens[0].kind).toBe('region');
    expect(intent.tokens[0].regionTokens).toContain('美国');
    expect(intent.tokens[1].kind).toBe('product');
  });

  it('行业大类词及其简称触发产品意图隔离并映射标准大类', () => {
    const intent = parseSearchIntent('照明');
    expect(intent.autoCategoryLock).toBe('product');
    expect(intent.tokens[0].kind).toBe('industry');
    expect(intent.tokens[0].matchedIndustries).toContain('照明产品');

    const combo = parseSearchIntent('德国 照明');
    expect(combo.autoCategoryLock).toBe('product');
    expect(combo.tokens.map(t => t.kind)).toEqual(['region', 'industry']);
  });

  it('用户显式选择 customer 类别时不强制覆盖为 product', () => {
    const intent = parseSearchIntent('台灯', 'customer');
    expect(intent.autoCategoryLock).toBeNull();
  });

  it('公司名不触发产品隔离，并带中英文双向别称', () => {
    const wm = parseSearchIntent('walmart');
    expect(wm.autoCategoryLock).toBeNull();
    expect(wm.tokens[0].kind).toBe('general');
    expect(wm.tokens[0].variants).toEqual(expect.arrayContaining(['walmart', '沃尔玛']));

    const wmCn = parseSearchIntent('沃尔玛');
    expect(wmCn.autoCategoryLock).toBeNull();
    expect(wmCn.tokens[0].variants).toEqual(expect.arrayContaining(['沃尔玛', 'walmart']));
  });

  it('英文多词短语（如 home depot / table lamp）正确合并为单 token', () => {
    const hd = parseSearchIntent('home depot');
    expect(hd.tokens).toHaveLength(1);
    expect(hd.tokens[0].kind).toBe('general');
    expect(hd.tokens[0].compactVariants).toEqual(expect.arrayContaining(['homedepot', '家得宝']));

    const lamp = parseSearchIntent('美国 table lamp');
    expect(lamp.tokens).toHaveLength(2);
    expect(lamp.tokens[0].kind).toBe('region');
    expect(lamp.tokens[1].kind).toBe('product');
    expect(lamp.tokens[1].variants).toContain('台灯');
    expect(lamp.autoCategoryLock).toBe('product');
  });

  it('公司 + 产品组合不锁定纯 product（交由 AND 精准命中）', () => {
    const intent = parseSearchIntent('walmart 空气炸锅');
    expect(intent.autoCategoryLock).toBeNull();
    expect(intent.tokens.map(t => t.kind)).toEqual(['general', 'product']);
  });

  it('限制最多 5 个 token 防止恶意超长输入', () => {
    const intent = parseSearchIntent('a b c d e f g h');
    expect(intent.tokens).toHaveLength(5);
  });
});

describe('本地精准匹配与分层打分 (scoreLocalReportMatch)', () => {
  const sampleReports = [
    {
      id: 'wm-main',
      title: 'Walmart - 360° 企业战略情报报告',
      category: 'customer',
      market_region: '美国',
      summary: '沃尔玛（Walmart Inc.）全球零售巨头',
      industries: '家居用品',
      primaryEntityName: 'Walmart',
      primaryAliases: ['沃尔玛', 'Walmart Inc.'],
    },
    {
      id: 'wm-sub',
      title: 'Walmart Central America - 360° 企业战略情报报告',
      category: 'customer',
      market_region: '哥斯达黎加',
      summary: '沃尔玛中美洲',
      industries: '家居用品',
      primaryEntityName: 'Walmart Central America',
    },
    {
      id: 'wm-hay',
      title: 'Hayneedle (Walmart Home Division) - 360° 企业战略情报报告',
      category: 'customer',
      market_region: '美国',
      summary: '沃尔玛旗下家居平台',
      industries: '家具',
      primaryEntityName: 'Hayneedle',
    },
    {
      id: 'wm-prod',
      title: '家用电器-空气炸锅-美国-Walmart渠道调研报告',
      category: 'product',
      market_region: '美国',
      summary: '针对 Walmart 渠道空气炸锅品类',
      industries: '家用电器',
    },
    {
      id: 'wm-noise',
      title: 'Eccotemp Systems - 360° 企业战略情报报告',
      category: 'customer',
      market_region: '美国',
      summary: '直供 Amazon、Home Depot、Walmart、Sam Club 等北美渠道',
      industries: '家用电器',
      primaryEntityName: 'Eccotemp Systems',
    },
    {
      id: 'lamp-prod',
      title: '美国 Costco 台灯（Table &amp; Desk Lamps）品类深度洞察与渠道对比报告',
      category: 'product',
      market_region: '美国',
      summary: '台灯品类报告',
      industries: '照明产品',
    },
    {
      id: 'stage-noise',
      title: 'Sound Technology - 360° 企业战略情报报告',
      category: 'customer',
      market_region: '英国',
      summary: '英国专业音响与舞台灯光贸易分销商',
      industries: '照明产品',
      primaryEntityName: 'Sound Technology',
    },
    {
      id: 'stage-title-noise',
      title: '英国专业舞台灯光渠道调研报告',
      category: 'product',
      market_region: '英国',
      summary: '舞台灯光分析',
      industries: '照明产品',
    },
    {
      id: 'target-main',
      title: 'Target - 360° 企业战略情报报告',
      category: 'customer',
      market_region: '美国',
      summary: '美国大型商超',
      industries: '家居用品',
      primaryEntityName: 'Target',
    },
    {
      id: 'targetti-noise',
      title: 'Targetti UK - 360° 企业战略情报报告',
      category: 'customer',
      market_region: '英国',
      summary: '意大利商业照明',
      industries: '照明产品',
      primaryEntityName: 'Targetti UK',
    },
    {
      id: 'ceiling-prod',
      title: '希腊 Kafkas 吸顶灯品类深度洞察与研发升级报告',
      category: 'product',
      market_region: '希腊',
      summary: '吸顶灯分析',
      industries: '照明产品',
    },
    {
      id: 'lighting-cust',
      title: 'Kosnic Lighting Limited - 360° 企业战略情报报告',
      category: 'customer',
      market_region: '英国',
      summary: '英国独立照明供应商',
      industries: '照明产品',
      primaryEntityName: 'Kosnic Lighting Limited',
    },
  ];

  it('搜 walmart：彻底过滤摘要噪音，且排序为 本尊(100) > 子公司前缀(85) > 括号子公司(65) > 渠道品类(60)', () => {
    const intent = parseSearchIntent('walmart');
    const ranked = sampleReports
      .map(r => ({ id: r.id, score: scoreLocalReportMatch(r, intent) }))
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score);

    expect(ranked.map(x => x.id)).toEqual(['wm-main', 'wm-sub', 'wm-hay', 'wm-prod']);
    expect(ranked.find(x => x.id === 'wm-noise')).toBeUndefined();
  });

  it('搜 沃尔玛：同样命中 Walmart 本尊且排在第一，并带出渠道品类报告', () => {
    const intent = parseSearchIntent('沃尔玛');
    const ranked = sampleReports
      .map(r => ({ id: r.id, score: scoreLocalReportMatch(r, intent) }))
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score);

    expect(ranked[0].id).toBe('wm-main');
    expect(ranked.map(x => x.id)).toContain('wm-prod');
  });

  it('搜 台灯：仅命中真正台灯品类报告，排除舞台灯光与摘要噪音', () => {
    const intent = parseSearchIntent('台灯');
    const ranked = sampleReports
      .map(r => ({ id: r.id, score: scoreLocalReportMatch(r, intent) }))
      .filter(x => x.score > 0);

    expect(ranked.map(x => x.id)).toEqual(['lamp-prod']);
  });

  it('搜 target：英文独立词边界排除 Targetti 误伤', () => {
    const intent = parseSearchIntent('target');
    const ranked = sampleReports
      .map(r => ({ id: r.id, score: scoreLocalReportMatch(r, intent) }))
      .filter(x => x.score > 0);

    expect(ranked.map(x => x.id)).toEqual(['target-main']);
  });

  it('搜 照明：仅返回照明品类报告（包含行业大类归属的吸顶灯），不带出照明客户洞察', () => {
    const intent = parseSearchIntent('照明');
    const ranked = sampleReports
      .map(r => ({ id: r.id, score: scoreLocalReportMatch(r, intent) }))
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score);

    expect(ranked.map(x => x.id)).toEqual(expect.arrayContaining(['lamp-prod', 'ceiling-prod']));
    expect(ranked.map(x => x.id)).not.toContain('lighting-cust');
  });
});
