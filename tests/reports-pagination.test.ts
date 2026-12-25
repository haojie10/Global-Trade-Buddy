import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  buildReportsWhereClause,
  getRegionTokens,
  queryReportsPage,
  REPORTS_DEFAULT_PAGE_SIZE,
  REPORTS_MAX_PAGE_SIZE,
} from '../lib/reports-query';
import { encodeSession } from '../lib/auth';

const mockPoolConnect = vi.fn();
const mockPoolQuery = vi.fn();

vi.mock('../lib/db', () => ({
  default: {
    connect: (...args: any[]) => mockPoolConnect(...args),
    query: (...args: any[]) => mockPoolQuery(...args),
  },
}));

describe('报告大厅服务端筛选条件构建 (reports-query)', () => {
  it('无筛选条件时返回空 WHERE 子句与空参数', () => {
    const res = buildReportsWhereClause({});
    expect(res.whereSql).toBe('');
    expect(res.params).toEqual([]);
    expect(res.hasFilters).toBe(false);
  });

  it('大区映射包含全球、规范名、简写与下属国家', () => {
    const naTokens = getRegionTokens('北美洲');
    expect(naTokens).toEqual(expect.arrayContaining(['全球', '北美洲', '北美', '美国', '加拿大', '墨西哥']));

    const euTokens = getRegionTokens('欧洲');
    expect(euTokens).toEqual(expect.arrayContaining(['全球', '欧洲', '德国', '英国', '法国']));
  });

  it('组合筛选生成参数化 WHERE 子句且不拼接原始用户输入，且不检索摘要 summary', () => {
    const malicious = "'; DROP TABLE reports; --";
    const res = buildReportsWhereClause({
      q: malicious,
      category: 'customer',
      region: '欧洲',
      industry: '五金工具',
    });

    expect(res.hasFilters).toBe(true);
    expect(res.whereSql).toContain('WHERE');
    expect(res.whereSql).not.toContain('DROP TABLE');
    expect(res.whereSql).not.toContain('r.summary');
    expect(res.params).toContain('customer');
    expect(res.params).toContain('%五金工具%');
  });

  it('搜产品词时自动锁定 category=product 且排除摘要，搜台灯带舞台灯光反误伤过滤', () => {
    const res = buildReportsWhereClause({ q: '台灯', category: 'All' });
    expect(res.whereSql).toContain("r.category = 'product'");
    expect(res.whereSql).not.toContain('r.summary');
    expect(res.params.some((p) => typeof p === 'string' && p.includes('舞台灯光'))).toBe(true);
  });

  it('搜公司名时关联主实体与别称并启用相关性打分排序（不查摘要、不查非主体渠道实体）', () => {
    const res = buildReportsWhereClause({ q: 'walmart', category: 'All' });
    expect(res.fromSql).toContain('LEFT JOIN entities pe ON r.primary_entity_id = pe.id');
    expect(res.whereSql).toContain('entity_aliases');
    expect(res.whereSql).not.toContain('r.summary');
    expect(res.whereSql).not.toContain('report_entities');
    expect(res.whereSql).not.toContain("r.category = 'product'");
    expect(res.orderBySql).toContain('THEN 100');
    expect(res.orderBySql).toContain('THEN 60');
  });

  it('搜多词组合（如 美国 台灯）生成跨字段 AND 条件并锁定 product', () => {
    const res = buildReportsWhereClause({ q: '美国 台灯', category: 'All' });
    expect(res.whereSql).toContain("r.category = 'product'");
    expect(res.whereSql).toContain('r.market_region');
    expect(res.params.some((p) => Array.isArray(p) && p.includes('美国'))).toBe(true);
  });

  it('无搜索词时保持极简 FROM reports r 与纯时间倒序，不产生额外 JOIN 开销', () => {
    const res = buildReportsWhereClause({ category: 'All' });
    expect(res.fromSql).toBe('FROM reports r');
    expect(res.orderBySql).toBe('ORDER BY r.created_at DESC');
  });
});

describe('报告大厅分页查询 (queryReportsPage)', () => {
  it('强制 LIMIT/OFFSET 分页、限制最大 pageSize，并截断超长 summary', async () => {
    const longSummary = '测'.repeat(200);
    const db = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('COUNT(*)')) {
          return { rows: [{ total: 45 }] };
        }
        return {
          rows: [
            {
              id: 'r1',
              title: '测试报告',
              category: 'customer',
              market_region: '欧洲',
              summary: longSummary,
              industries: '五金工具',
              is_unlocked: false,
              is_favorited: true,
            },
          ],
        };
      }),
    };

    const result = await queryReportsPage(db, {
      page: 2,
      pageSize: 999, // 应被截断到 REPORTS_MAX_PAGE_SIZE
      q: '测试',
      userId: 'u1',
      userRole: 'user',
    });

    expect(result.page).toBe(2);
    expect(result.pageSize).toBe(REPORTS_MAX_PAGE_SIZE);
    expect(result.total).toBe(45);
    expect(result.hasMore).toBe(false);
    expect(result.reports).toHaveLength(1);
    expect(result.reports[0].summary.length).toBe(153); // 150 + '...'
    expect(result.reports[0].summary.endsWith('...')).toBe(true);
    expect(result.reports[0].isUnlocked).toBe(false);
    expect(result.reports[0].isFavorited).toBe(true);

    const listCall = db.query.mock.calls.find(([sql]) => sql.includes('LIMIT') && sql.includes('OFFSET'));
    expect(listCall).toBeDefined();
    expect(listCall![0]).toContain('r.created_at DESC');
    expect(listCall![0]).toMatch(/LIMIT\s+\$\d+\s+OFFSET\s+\$\d+/);
    const params = listCall![1] as any[];
    expect(params.slice(-2)).toEqual([REPORTS_MAX_PAGE_SIZE, REPORTS_MAX_PAGE_SIZE]);
  });

  it('解码标题中的 HTML 实体（如 &amp; 和 &#x27;）', async () => {
    const db = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('COUNT(*)')) return { rows: [{ total: 1 }] };
        return {
          rows: [
            {
              id: 'r-html',
              title: '英国 Sainsbury&#x27;s 台灯（Table &amp; Desk）',
              category: 'product',
              market_region: '英国',
              summary: '摘要',
              industries: '照明产品',
            },
          ],
        };
      }),
    };
    const res = await queryReportsPage(db, { page: 1, q: '台灯' });
    expect(res.reports[0].title).toBe("英国 Sainsbury's 台灯（Table & Desk）");
  });

  it('COUNT 查询与列表查询的参数个数与 SQL 占位符索引严格一致（防止 PG 参数错位）', async () => {
    const calls: Array<{ sql: string; params: any[] }> = [];
    const db = {
      query: vi.fn(async (sql: string, params: any[] = []) => {
        calls.push({ sql, params });
        if (sql.includes('COUNT(*)')) return { rows: [{ total: 3 }] };
        return { rows: [] };
      }),
    };

    await queryReportsPage(db, {
      page: 1,
      pageSize: 20,
      q: 'walmart 空气炸锅',
      region: '北美洲',
      industry: '家用电器',
      userId: 'u-99',
      userRole: 'user',
    });

    expect(calls).toHaveLength(2);
    for (const call of calls) {
      const matches = Array.from(call.sql.matchAll(/\$(\d+)/g)).map((m) => Number(m[1]));
      const uniqueNums = new Set(matches);
      const maxNum = Math.max(...matches);
      expect(maxNum).toBe(call.params.length);
      expect(uniqueNums.size).toBe(call.params.length);
    }
  });

  it('管理员角色默认 isUnlocked=true，游客默认 isUnlocked=false 且不查 unlocks/favorites', async () => {
    const guestSqls: string[] = [];
    const guestDb = {
      query: vi.fn(async (sql: string) => {
        guestSqls.push(sql);
        if (sql.includes('COUNT(*)')) return { rows: [{ total: 1 }] };
        return {
          rows: [{ id: 'r1', title: 'T', category: 'product', market_region: '全球', summary: 'S', industries: '' }],
        };
      }),
    };
    const guestRes = await queryReportsPage(guestDb, { page: 1, userId: null, userRole: 'guest' });
    expect(guestRes.reports[0].isUnlocked).toBe(false);
    expect(guestRes.reports[0].isFavorited).toBe(false);
    expect(guestSqls.join('\n')).not.toContain('FROM unlocks');
    expect(guestSqls.join('\n')).not.toContain('FROM favorites');

    const adminDb = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('COUNT(*)')) return { rows: [{ total: 1 }] };
        return {
          rows: [{ id: 'r1', title: 'T', category: 'product', market_region: '全球', summary: 'S', industries: '', is_favorited: true }],
        };
      }),
    };
    const adminRes = await queryReportsPage(adminDb, { page: 1, userId: 'a1', userRole: 'admin' });
    expect(adminRes.reports[0].isUnlocked).toBe(true);
    expect(adminRes.reports[0].isFavorited).toBe(true);
  });
});

describe('报告大厅 SSR (pages/reports/index.tsx)', () => {
  beforeEach(() => {
    mockPoolConnect.mockReset();
    mockPoolQuery.mockReset();
  });

  it('已登录态设置 private 缓存头，且仅查询第 1 页 20 条报告与总数', async () => {
    const sqls: string[] = [];
    const fakeClient = {
      query: vi.fn(async (sql: string) => {
        sqls.push(sql);
        if (sql.includes('FROM users')) {
          return {
            rows: [
              {
                id: 'u-1',
                role: 'admin',
                permanent_credits: 500,
                subscription_credits: 0,
                free_quota: 500,
                download_quota: 10,
                member_type: 'free',
                nickname: 'Boss',
                email: 'boss@example.com',
              },
            ],
          };
        }
        if (sql.includes('COUNT(*)')) return { rows: [{ total: 18617 }] };
        return {
          rows: Array.from({ length: REPORTS_DEFAULT_PAGE_SIZE }, (_, i) => ({
            id: `r-${i}`,
            title: `Report ${i}`,
            category: 'customer',
            market_region: '欧洲',
            summary: 'summary',
            industries: '五金',
            is_favorited: false,
          })),
        };
      }),
      release: vi.fn(),
    };
    mockPoolConnect.mockResolvedValue(fakeClient);
    mockPoolQuery.mockResolvedValue({ rows: [{ reports: 18617, news: 768, industries: 55 }] });

    const { getServerSideProps } = await import('../pages/reports/index');
    const cookieVal = encodeSession({ userId: 'u-1', role: 'admin' });
    const headers: Record<string, string> = {};
    const ctx: any = {
      query: {},
      req: { headers: { cookie: `gtb_session=${cookieVal}` }, cookies: { gtb_session: cookieVal } },
      res: { setHeader: (k: string, v: string) => { headers[k] = v; } },
    };

    const res: any = await getServerSideProps(ctx);
    expect(res.props.reports).toHaveLength(REPORTS_DEFAULT_PAGE_SIZE);
    expect(res.props.totalCount).toBe(18617);
    expect(headers['Cache-Control']).toContain('private');
    expect(headers['Vary']).toBe('Cookie');
    const listSql = sqls.find((s) => s.includes('ORDER BY r.created_at DESC'));
    expect(listSql).toMatch(/LIMIT\s+\$\d+/);
  });
});

describe('报告大厅公开分页 API (/api/reports/list)', () => {
  beforeEach(() => {
    mockPoolConnect.mockReset();
    mockPoolQuery.mockReset();
  });

  it('拒绝非 GET 请求返回 405，GET 返回分页数据结构', async () => {
    const fakeClient = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('COUNT(*)')) return { rows: [{ total: 25 }] };
        return {
          rows: [
            { id: 'r1', title: '德国工具', category: 'product', market_region: '欧洲', summary: '详情', industries: '五金' },
          ],
        };
      }),
      release: vi.fn(),
    };
    mockPoolConnect.mockResolvedValue(fakeClient);

    const handler = (await import('../pages/api/reports/list')).default;

    const makeRes = () => {
      const r: any = { statusCode: 200, body: null };
      r.status = (c: number) => { r.statusCode = c; return r; };
      r.json = (b: any) => { r.body = b; return r; };
      return r;
    };

    const postRes = makeRes();
    await handler({ method: 'POST', query: {}, headers: {} } as any, postRes);
    expect(postRes.statusCode).toBe(405);

    const getRes = makeRes();
    await handler(
      { method: 'GET', query: { page: '1', pageSize: '20', q: '德国', region: '欧洲' }, headers: {}, cookies: {} } as any,
      getRes
    );
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.total).toBe(25);
    expect(getRes.body.hasMore).toBe(true);
    expect(getRes.body.reports).toHaveLength(1);
  });
});
