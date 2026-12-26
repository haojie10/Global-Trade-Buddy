import { describe, it, expect, vi } from 'vitest';
import type { PoolClient } from 'pg';
import {
  areDomainsCompatible,
  extractApexDomain,
  formatTaskCompanyNameWithCountry,
  injectMissingCompetitorLinks,
  matchCompetitorToReport,
  matchCompetitorToTask,
  matchCountries,
  splitAliasesMeta,
} from '../lib/entity-matcher';
import {
  cleanCompanyName,
  discoverAndQueueCompetitors,
  parseCompetitorString,
} from '../lib/competitor-discoverer';
import { runPostPublishSideEffects } from '../lib/report-publisher';
import {
  agentReportsHandler,
  clearAgentReportsAllCache,
  getAllReportsCached,
} from '../pages/api/agent/reports';

describe('统一三要素实体匹配工具 (lib/entity-matcher)', () => {
  it('正确提取全球常见多级国别根域名并过滤非域名文本', () => {
    expect(extractApexDomain('https://www.aldi.us/en/')).toBe('aldi.us');
    expect(extractApexDomain('https://www.rewe-group.com')).toBe('rewe-group.com');
    expect(extractApexDomain('https://fencing.bekaert.com')).toBe('bekaert.com');
    expect(extractApexDomain('https://whsmithplc.co.uk')).toBe('whsmithplc.co.uk');
    expect(extractApexDomain('https://korkmaz.com.tr/products')).toBe('korkmaz.com.tr');
    expect(extractApexDomain('REWE Group')).toBe('');
  });

  it('正确判定域名兼容性（含同根、SLD 包含与品牌缩写，排除无关域名）', () => {
    expect(areDomainsCompatible('rewe.de', 'rewe-group.com', 'rewe')).toBe(true);
    expect(areDomainsCompatible('lcw.com', 'lcwaikiki.com', 'lc waikiki')).toBe(true);
    expect(areDomainsCompatible('beka-cookware.com', 'beka-electronics.fr', 'beka')).toBe(false);
    expect(areDomainsCompatible('aldi-nord.de', 'aldi-sued.de', 'aldi nord')).toBe(false);
  });

  it('支持中英文国家名归一化与主市场国严格比对', () => {
    expect(matchCountries('Germany', '德国, 奥地利', { primaryOnlyB: true }).matched).toBe(true);
    expect(matchCountries('奥地利', '德国, 奥地利', { primaryOnlyB: true }).matched).toBe(false);
    expect(matchCountries('奥地利', '德国, 奥地利', { primaryOnlyB: false }).matched).toBe(true);

    const cross = matchCountries('德国', '美国', { primaryOnlyB: true });
    expect(cross.matched).toBe(false);
    expect(cross.specificCompared).toBe(true);

    // 市场区域为空时，从标题括号中兜底识别主市场国
    const fallbackTitle = matchCountries('德国', '全球', {
      primaryOnlyB: true,
      fallbackTitleB: 'ALDI (US) - 360° 企业战略情报报告',
    });
    expect(fallbackTitle.matched).toBe(false);
    expect(fallbackTitle.countriesB).toEqual(['美国']);
  });

  it('cleanCompanyName 保留合法配对国别括号，同时去除外层冗余括号与法律后缀', () => {
    expect(cleanCompanyName('ALDI (Germany)')).toBe('ALDI (Germany)');
    expect(cleanCompanyName('TEDi GmbH & Co. KG')).toBe('TEDi');
    expect(cleanCompanyName('(EDEKA)')).toBe('EDEKA');
  });

  it('splitAliasesMeta 保留域名/URL 型别名且不截断 https://', () => {
    expect(splitAliasesMeta('REWE, https://www.rewe.de, rewe.de / REWE Markt')).toEqual([
      'REWE',
      'https://www.rewe.de',
      'rewe.de',
      'REWE Markt',
    ]);
  });

  it('案例 1：ALDI|德国 绝不被已有《ALDI (US)》拦截，并标记跨国同名冲突', () => {
    const decision = matchCompetitorToReport(
      { name: 'ALDI', country: '德国', website: 'https://www.aldi.com' },
      {
        id: 'rep-aldi-us',
        title: 'ALDI (US) - 360° 企业战略情报报告',
        primaryCompany: 'ALDI (US)',
        marketRegion: '美国',
        website: 'https://www.aldi.us',
        aliases: ['ALDI USA', 'Aldi Inc.'],
      }
    );

    expect(decision.matched).toBe(false);
    expect(decision.sameNameDifferentCountry).toBe(true);
    expect(formatTaskCompanyNameWithCountry('ALDI', '德国')).toBe('ALDI (Germany)');
    expect(formatTaskCompanyNameWithCountry('ALDI (Germany)', '德国')).toBe('ALDI (Germany)');
  });

  it('案例 2：REWE|德国 完整闭环命中《REWE Group》（支持别名域名 Tier 1、文本别名 Tier 2、集团简称 Tier 2）', () => {
    // 2a. aliases 含子品牌域名 rewe.de -> Tier 1 直接命中
    const tier1 = matchCompetitorToReport(
      { name: 'REWE', country: '德国', website: 'https://www.rewe.de' },
      {
        id: 'rep-rewe',
        title: 'REWE Group - 360° 企业战略情报报告',
        primaryCompany: 'REWE Group',
        marketRegion: '德国, 奥地利',
        website: 'https://www.rewe-group.com',
        aliases: ['REWE', 'rewe.de'],
      }
    );
    expect(tier1.matched).toBe(true);
    expect(tier1.tier).toBe(1);

    // 2b. aliases 仅含简称 REWE + 集团官网 rewe-group.com -> Tier 2 精准命中
    const tier2Alias = matchCompetitorToReport(
      { name: 'REWE', country: '德国', website: 'https://www.rewe.de' },
      {
        id: 'rep-rewe',
        title: 'REWE Group - 360° 企业战略情报报告',
        primaryCompany: 'REWE Group',
        marketRegion: '德国, 奥地利',
        website: 'https://www.rewe-group.com',
        aliases: ['REWE'],
      }
    );
    expect(tier2Alias.matched).toBe(true);
    expect(tier2Alias.tier).toBe(2);

    // 2c. 即使未填 aliases，同国 + 集团后缀剥离 + 域名兼容 -> Tier 2 命中
    const tier2Group = matchCompetitorToReport(
      { name: 'REWE', country: '德国', website: 'https://www.rewe.de' },
      {
        id: 'rep-rewe',
        title: 'REWE Group - 360° 企业战略情报报告',
        primaryCompany: 'REWE Group',
        marketRegion: '德国',
        website: 'https://www.rewe-group.com',
        aliases: [],
      }
    );
    expect(tier2Group.matched).toBe(true);
    expect(tier2Group.tier).toBe(2);
  });

  it('案例 3 与反例：EDEKA 不错配 Netto；ALDI Nord 不错配 ALDI SÜD', () => {
    const edekaVsNetto = matchCompetitorToReport(
      { name: 'EDEKA', country: '德国', website: 'https://www.edeka.de' },
      {
        id: 'rep-netto',
        title: 'Netto Marken-Discount - 360° 企业战略情报报告',
        primaryCompany: 'Netto Marken-Discount',
        marketRegion: '德国',
        website: 'https://www.netto-online.de',
        aliases: ['Netto'],
      }
    );
    expect(edekaVsNetto.matched).toBe(false);

    const nordVsSued = matchCompetitorToReport(
      { name: 'ALDI Nord', country: '德国', website: 'https://www.aldi-nord.de' },
      {
        id: 'rep-aldi-sued',
        title: 'ALDI SÜD - 360° 企业战略情报报告',
        primaryCompany: 'ALDI SÜD',
        marketRegion: '德国',
        website: 'https://www.aldi-sued.de',
        aliases: ['ALDI South'],
      }
    );
    expect(nordVsSued.matched).toBe(false);
  });

  it('任务池三要素防重：同国同主体跳过，跨国不同域名不误拦', () => {
    const sameCountry = matchCompetitorToTask(
      { name: 'EDEKA', country: '德国', website: 'https://www.edeka.de' },
      { id: 't-1', seq_no: 12, company_name: 'EDEKA', country: '德国', website: 'https://www.edeka.de', status: 'pending' }
    );
    expect(sameCountry.matched).toBe(true);

    const diffCountry = matchCompetitorToTask(
      { name: 'ALDI', country: '德国', website: 'https://www.aldi.de' },
      { id: 't-2', seq_no: 15, company_name: 'ALDI', country: '美国', website: 'https://www.aldi.us', status: 'completed' }
    );
    expect(diffCountry.matched).toBe(false);
    expect(diffCountry.sameNameDifferentCountry).toBe(true);
  });

  it('后端超链接兜底替换：安全注入缺失链接、优先竞品区且不碰 head 或已有 <a>', () => {
    const sampleHtml = `<!DOCTYPE html><html><head>
      <title>Kaufland (Germany)</title>
      <meta name="competitors" content="REWE|德国|https://www.rewe.de|综合超市">
    </head><body>
      <section><h2>概述</h2><p>在德国市场，REWE 是核心竞争对手，另外 <a href="https://external.example">REWE</a> 的外链不应嵌套。</p></section>
      <section><h2>竞品对比与市场定位</h2><p>对比 REWE 门店网络与采购体系。</p></section>
    </body></html>`;

    const res = injectMissingCompetitorLinks(sampleHtml, [
      {
        competitor: 'REWE',
        rawCompetitor: 'REWE',
        reportId: 'rep-rewe-123',
        reportTitle: 'REWE Group - 360° 企业战略情报报告',
        reportUrl: 'https://marketgraphic.cn/reports/rep-rewe-123',
      },
    ]);

    expect(res.totalInjected).toBe(2);
    expect(res.injectedReportIds).toEqual(['rep-rewe-123']);
    // head 不应被修改
    expect(res.html).toContain('<meta name="competitors" content="REWE|德国|https://www.rewe.de|综合超市">');
    // 已有 <a> 不应嵌套 <a>
    expect(res.html).toContain('<a href="https://external.example">REWE</a>');
    // 幂等校验：再次执行不再重复注入
    const secondRun = injectMissingCompetitorLinks(res.html, [
      {
        competitor: 'REWE',
        rawCompetitor: 'REWE',
        reportId: 'rep-rewe-123',
        reportTitle: 'REWE Group - 360° 企业战略情报报告',
        reportUrl: 'https://marketgraphic.cn/reports/rep-rewe-123',
      },
    ]);
    expect(secondRun.totalInjected).toBe(0);
  });
});

describe('Kaufland (Germany) 端到端竞品裂变与后端超链接兜底闭环', () => {
  it('ALDI|德国 裂变为 ALDI (Germany)，REWE|德国 命中 REWE Group 并自动补链，EDEKA|德国 任务池防重跳过', async () => {
    const insertedTasks: any[] = [];
    const updatedReports: any[] = [];

    const mockDb = {
      query: vi.fn(async (sql: string, params: any[] = []) => {
        if (sql.includes('WITH candidate_ids AS')) {
          const patterns: string[] = params[0] || [];
          const joined = patterns.join(' ').toLowerCase();
          if (joined.includes('aldi')) {
            return {
              rows: [
                {
                  id: 'rep-aldi-us',
                  title: 'ALDI (US) - 360° 企业战略情报报告',
                  market_region: '美国',
                  primary_company: 'ALDI (US)',
                  entity_website: 'https://www.aldi.us',
                  entity_aliases: ['ALDI USA'],
                  report_aliases: ['ALDI USA'],
                  head_html: '<meta name="company_website" content="https://www.aldi.us">',
                },
              ],
            };
          }
          if (joined.includes('rewe')) {
            return {
              rows: [
                {
                  id: 'rep-rewe-group',
                  title: 'REWE Group - 360° 企业战略情报报告',
                  market_region: '德国, 奥地利',
                  primary_company: 'REWE Group',
                  entity_website: 'https://www.rewe-group.com',
                  entity_aliases: ['REWE'],
                  report_aliases: ['REWE', 'rewe.de'],
                  head_html: '<meta name="company_website" content="https://www.rewe-group.com"><meta name="company_aliases" content="REWE, rewe.de">',
                },
              ],
            };
          }
          if (joined.includes('edeka')) {
            return {
              rows: [
                {
                  id: 'rep-netto',
                  title: 'Netto Marken-Discount - 360° 企业战略情报报告',
                  market_region: '德国',
                  primary_company: 'Netto Marken-Discount',
                  entity_website: 'https://www.netto-online.de',
                  entity_aliases: ['Netto'],
                  report_aliases: [],
                  head_html: '<meta name="company_website" content="https://www.netto-online.de">',
                },
              ],
            };
          }
          return { rows: [] };
        }

        if (sql.includes('FROM research_tasks')) {
          const patterns: string[] = params[0] || [];
          const joined = patterns.join(' ').toLowerCase();
          if (joined.includes('edeka')) {
            return {
              rows: [
                {
                  id: 'task-edeka',
                  seq_no: 88,
                  company_name: 'EDEKA',
                  country: '德国',
                  website: 'https://www.edeka.de',
                  status: 'pending',
                },
              ],
            };
          }
          return { rows: [] };
        }

        if (sql.includes('INSERT INTO research_tasks')) {
          insertedTasks.push({
            batch_name: params[0],
            company_name: params[1],
            country: params[2],
            website: params[3],
            industry: params[4],
            source_report_id: params[5],
            source_company_name: params[6],
          });
          return { rows: [] };
        }

        if (sql.includes('UPDATE reports SET content_html')) {
          updatedReports.push({ html: params[0], id: params[1] });
          return { rows: [] };
        }

        return { rows: [] };
      }),
    } as unknown as PoolClient;

    const kauflandHtml = `<!DOCTYPE html><html><head>
      <title>Kaufland (Germany) - 360° 企业战略情报报告</title>
      <meta name="company_name" content="Kaufland">
      <meta name="company_website" content="https://www.kaufland.de">
      <meta name="competitors" content="ALDI|德国|https://www.aldi.com|折扣超市, REWE|德国|https://www.rewe.de|综合超市, EDEKA|德国|https://www.edeka.de|零售合作社">
    </head><body>
      <section><h2>竞品对比与市场定位</h2><p>Kaufland 在德国与 ALDI、REWE、EDEKA 展开全面竞争。</p></section>
    </body></html>`;

    const result = await runPostPublishSideEffects(mockDb, {
      newReportId: '11111111-1111-1111-1111-111111111111',
      finalCategory: 'customer',
      metaCompetitors:
        'ALDI|德国|https://www.aldi.com|折扣超市, REWE|德国|https://www.rewe.de|综合超市, EDEKA|德国|https://www.edeka.de|零售合作社',
      metaCompanyName: 'Kaufland',
      metaCompanyWebsite: 'https://www.kaufland.de',
      primaryEntName: 'kaufland',
      title: 'Kaufland (Germany) - 360° 企业战略情报报告',
      finalMarketRegion: '德国',
      oldContentHtmlForUpdate: null,
      cleanHtml: kauflandHtml,
    });

    // 1. ALDI (Germany) 成功裂变入池
    expect(result.queuedCompetitors).toEqual(['ALDI (Germany)']);
    expect(insertedTasks).toHaveLength(1);
    expect(insertedTasks[0]).toMatchObject({
      company_name: 'ALDI (Germany)',
      country: '德国',
      website: 'https://www.aldi.com',
    });

    // 2. REWE 命中 REWE Group，且后端自动补注了超链接
    expect(result.matchedCompetitors).toHaveLength(1);
    expect(result.matchedCompetitors[0]).toMatchObject({
      competitor: 'REWE',
      reportId: 'rep-rewe-group',
      matchTier: 1,
      linkInjected: true,
    });
    expect(result.backfilledLinksCount).toBe(1);
    expect(updatedReports).toHaveLength(1);
    expect(updatedReports[0].html).toContain('https://marketgraphic.cn/reports/rep-rewe-group');

    // 3. EDEKA 任务池防重跳过，REWE 已有报告跳过
    expect(result.skippedCompetitors.some(s => s.includes('EDEKA') && s.includes('#88'))).toBe(true);
    expect(result.skippedCompetitors.some(s => s.includes('REWE') && s.includes('rep-rewe-group'))).toBe(true);
  });

  it('parseCompetitorString 兼容多国默认回落取首国与连写管道格式', () => {
    const parsed = parseCompetitorString(
      'ALDI|德国|https://www.aldi.de|折扣店, EDEKA',
      '德国, 奥地利'
    );
    expect(parsed).toEqual([
      { name: 'ALDI', rawName: 'ALDI', country: '德国', website: 'https://www.aldi.de', description: '折扣店' },
      { name: 'EDEKA', rawName: 'EDEKA', country: '德国' },
    ]);
  });

  it('discoverAndQueueCompetitors 跳过与母公司同根域名的竞品', async () => {
    const mockDb = { query: vi.fn(async () => ({ rows: [] })) } as unknown as PoolClient;
    const res = await discoverAndQueueCompetitors(
      mockDb,
      'Kaufland DE|德国|https://www.kaufland.de|本品牌',
      'Kaufland',
      '11111111-1111-1111-1111-111111111111',
      '德国',
      '竞品裂变发现',
      'https://kaufland.de'
    );
    expect(res.added).toEqual([]);
    expect(res.skipped).toHaveLength(1);
    expect(mockDb.query).not.toHaveBeenCalled();
  });

  it('供应商、母公司与姐妹公司自动补注正文超链接且不进入任务池，同时严格防短词与跨国歧义误链', async () => {
    const insertedTasks: any[] = [];
    const updatedReports: any[] = [];

    const mockDb = {
      query: vi.fn(async (sql: string, params: any[] = []) => {
        if (sql.includes('WITH candidate_ids AS')) {
          const patterns: string[] = params[0] || [];
          const joined = patterns.join(' ').toLowerCase();
          if (joined.includes('bosch')) {
            return {
              rows: [
                {
                  id: 'rep-bosch',
                  title: 'Robert Bosch - 360° 企业战略情报报告',
                  market_region: '德国',
                  primary_company: 'Robert Bosch',
                  entity_website: 'https://www.bosch.com',
                  entity_aliases: ['Bosch'],
                  report_aliases: [],
                  head_html: '<meta name="company_website" content="https://www.bosch.com">',
                },
              ],
            };
          }
          if (joined.includes('schwarz')) {
            return {
              rows: [
                {
                  id: 'rep-schwarz',
                  title: 'Schwarz Gruppe - 360° 企业战略情报报告',
                  market_region: '德国',
                  primary_company: 'Schwarz Gruppe',
                  entity_website: 'https://gruppe.schwarz',
                  entity_aliases: ['Schwarz Group'],
                  report_aliases: [],
                  head_html: '<meta name="company_website" content="https://gruppe.schwarz">',
                },
              ],
            };
          }
          if (joined.includes('lidl')) {
            return {
              rows: [
                {
                  id: 'rep-lidl',
                  title: 'Lidl - 360° 企业战略情报报告',
                  market_region: '德国, 法国',
                  primary_company: 'Lidl',
                  entity_website: 'https://www.lidl.de',
                  entity_aliases: [],
                  report_aliases: [],
                  head_html: '<meta name="company_website" content="https://www.lidl.de">',
                },
              ],
            };
          }
          if (joined.includes('aldi')) {
            // 跨国同名冲突：库里同时有美国和德国两个 ALDI
            return {
              rows: [
                {
                  id: 'rep-aldi-us',
                  title: 'ALDI (US) - 360° 企业战略情报报告',
                  market_region: '美国',
                  primary_company: 'ALDI (US)',
                  entity_website: 'https://www.aldi.us',
                  entity_aliases: ['ALDI'],
                  report_aliases: [],
                  head_html: '',
                },
                {
                  id: 'rep-aldi-de',
                  title: 'ALDI (Germany) - 360° 企业战略情报报告',
                  market_region: '德国',
                  primary_company: 'ALDI (Germany)',
                  entity_website: 'https://www.aldi.de',
                  entity_aliases: ['ALDI'],
                  report_aliases: [],
                  head_html: '',
                },
              ],
            };
          }
          return { rows: [] };
        }

        if (sql.includes('INSERT INTO research_tasks')) {
          insertedTasks.push(params);
          return { rows: [] };
        }

        if (sql.includes('UPDATE reports SET content_html')) {
          updatedReports.push({ html: params[0], id: params[1] });
          return { rows: [] };
        }

        return { rows: [] };
      }),
    } as unknown as PoolClient;

    const html = `<!DOCTYPE html><html><head>
      <title>Kaufland (Germany) - 360° 企业战略情报报告</title>
      <meta name="company_name" content="Kaufland">
      <meta name="suppliers" content="Robert Bosch, 3M, ALDI">
      <meta name="sister_parents" content="Schwarz Gruppe, Lidl, Kaufland">
    </head><body>
      <section><h2>股权与集团架构</h2><p>Kaufland 隶属于 Schwarz Gruppe，与姐妹品牌 Lidl 共享欧洲物流网络。</p></section>
      <section><h2>核心供应链</h2><p>核心设备由 Robert Bosch 提供，辅料合作方包括 3M 与 ALDI。</p></section>
    </body></html>`;

    const result = await runPostPublishSideEffects(mockDb, {
      newReportId: '22222222-2222-2222-2222-222222222222',
      finalCategory: 'customer',
      metaCompetitors: '',
      metaSuppliers: 'Robert Bosch, 3M, ALDI',
      metaSisterParents: 'Schwarz Gruppe, Lidl, Kaufland',
      metaCompanyName: 'Kaufland',
      metaCompanyWebsite: 'https://www.kaufland.de',
      primaryEntName: 'kaufland',
      title: 'Kaufland (Germany) - 360° 企业战略情报报告',
      finalMarketRegion: '德国',
      oldContentHtmlForUpdate: null,
      cleanHtml: html,
    });

    // 1. 供应商/母姐妹公司绝不进入 research_tasks 裂变池
    expect(insertedTasks).toHaveLength(0);
    expect(result.queuedCompetitors).toEqual([]);

    // 2. Robert Bosch (supplier)、Schwarz Gruppe & Lidl (sister_parent) 精准命中并补链；
    //    3M（词长 < 4）、ALDI（跨国同名歧义）、Kaufland（自链）均被安全拦截
    const matchedIds = result.matchedCompetitors.map(m => m.reportId).sort();
    expect(matchedIds).toEqual(['rep-bosch', 'rep-lidl', 'rep-schwarz']);
    expect(result.backfilledLinksCount).toBe(3);
    expect(updatedReports).toHaveLength(1);
    expect(updatedReports[0].html).toContain('https://marketgraphic.cn/reports/rep-bosch');
    expect(updatedReports[0].html).toContain('https://marketgraphic.cn/reports/rep-schwarz');
    expect(updatedReports[0].html).toContain('https://marketgraphic.cn/reports/rep-lidl');
    expect(updatedReports[0].html).not.toContain('rep-aldi-us');
    expect(updatedReports[0].html).not.toContain('rep-aldi-de');
  });
});

describe('GET /api/agent/reports 别名与域名查重返回契约', () => {
  it('查询 company=REWE&website=https://www.rewe.de 时返回完整 aliases 与 website', async () => {
    const prevKey = process.env.AGENT_API_KEY;
    process.env.AGENT_API_KEY = 'test-master-key';

    let capturedSql = '';
    let capturedParams: any[] = [];
    const mockDb = {
      query: vi.fn(async (sql: string, params: any[] = []) => {
        capturedSql = sql;
        capturedParams = params;
        return {
          rows: [
            {
              id: 'rep-rewe-group',
              title: 'REWE Group - 360° 企业战略情报报告',
              category: 'customer',
              market_region: '德国, 奥地利',
              created_at: new Date('2026-10-01T00:00:00Z'),
              primary_company: 'REWE Group',
              entity_website: 'https://www.rewe-group.com',
              entity_aliases: ['REWE'],
              report_aliases: ['REWE Markt'],
              industry_names: '综合商超',
              head_html:
                '<meta name="company_aliases" content="REWE, rewe.de"><meta name="company_website" content="">',
            },
          ],
        };
      }),
    } as unknown as PoolClient;

    let statusCode = 200;
    let body: any = null;
    const req = {
      method: 'GET',
      query: { company: 'REWE', website: 'https://www.rewe.de', category: 'customer' },
      headers: { authorization: 'Bearer test-master-key' },
      cookies: {},
    } as any;
    const res = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(data: any) {
        body = data;
        return this;
      },
      setHeader() {
        return this;
      },
    } as any;

    try {
      await agentReportsHandler(req, res, mockDb);
    } finally {
      if (prevKey === undefined) delete process.env.AGENT_API_KEY;
      else process.env.AGENT_API_KEY = prevKey;
    }

    expect(statusCode).toBe(200);
    expect(capturedSql).toContain('report_entity_aliases');
    expect(capturedSql).not.toMatch(/SUBSTRING\(\s*r2\.content_html/i);
    expect(capturedSql).not.toMatch(/COALESCE\(\s*e2\.website/i);
    expect(capturedParams[2]).toBe('%rewe.de%');
    expect(body.exists).toBe(true);
    expect(body.matched).toHaveLength(1);
    expect(body.matched[0]).toMatchObject({
      id: 'rep-rewe-group',
      primary_company: 'REWE Group',
      company_name: 'REWE Group',
      website: 'https://www.rewe-group.com',
      aliases: ['REWE Markt', 'REWE', 'rewe.de'],
    });
  });

  it('discoverAndQueueCompetitors 的召回 SQL 禁止对 content_html 做全表 SUBSTRING 扫描或破坏 website 索引', async () => {
    const capturedSqls: string[] = [];
    const mockDb = {
      query: vi.fn(async (sql: string) => {
        capturedSqls.push(sql);
        return { rows: [] };
      }),
    } as unknown as PoolClient;

    await discoverAndQueueCompetitors(
      mockDb,
      'Acme Corp|德国|https://www.acme.de|工业设备',
      'Other Corp',
      '11111111-1111-1111-1111-111111111111',
      '德国'
    );

    const candidateSql = capturedSqls.find(s => s.includes('WITH candidate_ids AS'));
    const tasksSql = capturedSqls.find(s => s.includes('FROM research_tasks'));
    expect(candidateSql).toBeTruthy();
    expect(tasksSql).toBeTruthy();
    expect(candidateSql).not.toMatch(/SUBSTRING\(\s*r2\.content_html/i);
    expect(candidateSql).not.toMatch(/COALESCE\(\s*e2\.website/i);
    expect(candidateSql).toContain('UNION');
    expect(tasksSql).not.toMatch(/COALESCE\(\s*website/i);
    expect(tasksSql).toContain('UNION');
  });

  it('GET /api/agent/reports?all=true 严禁扫描 content_html，且采用预聚合 CTE 避免笛卡尔积与磁盘溢出', async () => {
    const prevKey = process.env.AGENT_API_KEY;
    process.env.AGENT_API_KEY = 'test-master-key';

    let capturedSql = '';
    const mockDb = {
      query: vi.fn(async (sql: string) => {
        capturedSql = sql;
        return {
          rows: [
            {
              id: 'rep-1',
              title: 'REWE Group - 360° 企业战略情报报告',
              category: 'customer',
              market_region: '德国',
              created_at: new Date('2026-12-20T00:00:00Z'),
              primary_company: 'REWE Group',
              entity_website: 'https://www.rewe-group.com',
              entity_aliases: ['REWE'],
              report_aliases: ['rewe.de'],
              industry_names: '综合商超',
            },
          ],
        };
      }),
    } as unknown as PoolClient;

    let statusCode = 200;
    let body: any = null;
    const req = {
      method: 'GET',
      query: { all: 'true' },
      headers: { authorization: 'Bearer test-master-key' },
      cookies: {},
    } as any;
    const res = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(data: any) {
        body = data;
        return this;
      },
      setHeader() {
        return this;
      },
    } as any;

    try {
      await agentReportsHandler(req, res, mockDb);
    } finally {
      if (prevKey === undefined) delete process.env.AGENT_API_KEY;
      else process.env.AGENT_API_KEY = prevKey;
    }

    expect(statusCode).toBe(200);
    expect(capturedSql).not.toMatch(/content_html/i);
    expect(capturedSql).toContain('ea_agg');
    expect(capturedSql).toContain('rea_agg');
    expect(capturedSql).toContain('ind_agg');
    expect(body.total).toBe(1);
    expect(body.reports[0]).toMatchObject({
      id: 'rep-1',
      primary_company: 'REWE Group',
      website: 'https://www.rewe-group.com',
      aliases: ['rewe.de', 'REWE'],
      products: '综合商超',
    });
  });

  it('getAllReportsCached 对并发 all=true 请求执行 Single-Flight 合并，并在 TTL 内命中内存缓存', async () => {
    clearAgentReportsAllCache();
    let loaderCalls = 0;

    const loader = async () => {
      loaderCalls += 1;
      await new Promise(resolve => setTimeout(resolve, 20));
      const payload = { total: 1, page: 1, pageSize: 500, reports: [{ id: 'r-1' }] };
      return {
        payload,
        json: JSON.stringify(payload),
        expiresAt: Date.now() + 60_000,
      };
    };

    const [a, b, c] = await Promise.all([
      getAllReportsCached('All', 'https://marketgraphic.cn', loader),
      getAllReportsCached('All', 'https://marketgraphic.cn', loader),
      getAllReportsCached('All', 'https://marketgraphic.cn', loader),
    ]);
    expect(loaderCalls).toBe(1);
    expect(a.payload.total).toBe(1);
    expect(b.json).toBe(a.json);
    expect(c.json).toBe(a.json);

    // TTL 内再次访问仍直接命中缓存
    const d = await getAllReportsCached('All', 'https://marketgraphic.cn', loader);
    expect(loaderCalls).toBe(1);
    expect(d.json).toBe(a.json);

    clearAgentReportsAllCache();
  });

  it('旧版 GTB-Agent-EntityLinker/1.0 拉取 all=true 时直接短路返回轻量空列表且不查库，传 force=1 可强制放行', async () => {
    const prevKey = process.env.AGENT_API_KEY;
    process.env.AGENT_API_KEY = 'test-master-key';

    const mockDb = {
      query: vi.fn(async () => ({ rows: [] })),
    } as unknown as PoolClient;

    let statusCode = 0;
    let body: any = null;
    const req = {
      method: 'GET',
      query: { all: 'true' },
      headers: {
        authorization: 'Bearer test-master-key',
        'user-agent': 'GTB-Agent-EntityLinker/1.0',
      },
      cookies: {},
    } as any;
    const res = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(data: any) {
        body = data;
        return this;
      },
      setHeader() {
        return this;
      },
    } as any;

    try {
      await agentReportsHandler(req, res, mockDb);
      expect(statusCode).toBe(200);
      expect(body.reports).toEqual([]);
      expect(body.total).toBe(0);
      expect(body.delegatedToServerPublish).toBe(true);
      expect(mockDb.query).not.toHaveBeenCalled();

      // 传 force=1 时放行查库
      req.query = { all: 'true', force: '1' };
      await agentReportsHandler(req, res, mockDb);
      expect(mockDb.query).toHaveBeenCalledTimes(1);
    } finally {
      if (prevKey === undefined) delete process.env.AGENT_API_KEY;
      else process.env.AGENT_API_KEY = prevKey;
    }
  });
});
