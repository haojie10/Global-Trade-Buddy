import { describe, it, expect, vi } from 'vitest';
import { buildReportMaps, createSwrCache, matchReportsForContact } from '../lib/admin-contacts-cache';

const row = (over: Partial<any> = {}) => ({
  id: 'r1',
  title: 'Lowe\'s Companies - 360° Insight',
  category: 'Hardware',
  market_region: 'North America',
  canonical_name: null,
  meta_site: null,
  meta_comp: null,
  ...over,
});

describe('buildReportMaps — 与原 API / crm-service 引用判定规则保持一致', () => {
  it('按 company_website 提取根域名建立域名索引', () => {
    const maps = buildReportMaps([row({ meta_site: 'https://www.Lowes.com/x' })]);
    expect(maps.domains).toEqual(['lowes.com']);
    expect(maps.byDomain['lowes.com'][0]).toEqual({
      id: 'r1', title: row().title, category: 'Hardware', market_region: 'North America',
    });
  });

  it('公司名优先级: meta_comp > canonical_name > 标题前缀，并做纯净化', () => {
    expect(buildReportMaps([row({ meta_comp: 'ACME Corp', canonical_name: 'X Y Z' })]).names).toEqual(['acme']);
    expect(buildReportMaps([row({ canonical_name: 'Home Depot Inc' })]).names).toEqual(['home depot']);
    expect(buildReportMaps([row()]).names).toEqual(['lowe s companies']);
  });

  it('纯净名长度 < 3 的不进入名称索引', () => {
    expect(buildReportMaps([row({ meta_comp: 'AB Inc' })]).names).toEqual([]);
  });

  it('同一键最多保留 3 条报告，但 domains/names 去重', () => {
    const rows = [1, 2, 3, 4].map(i => row({ id: `r${i}`, meta_site: 'lowes.com' }));
    const maps = buildReportMaps(rows);
    expect(maps.byDomain['lowes.com'].map(r => r.id)).toEqual(['r1', 'r2', 'r3']);
    expect(maps.domains).toEqual(['lowes.com']);
  });

  it('matchReportsForContact: 先域名后纯净名，大小写/空格不敏感', () => {
    const maps = buildReportMaps([
      row({ id: 'd', meta_site: 'lowes.com', meta_comp: 'Other Name' }),
      row({ id: 'n', meta_comp: 'Home Depot Inc' }),
    ]);
    expect(matchReportsForContact(maps, { website_domain: ' Lowes.com ', clean_company_name: 'home depot' })[0].id).toBe('d');
    expect(matchReportsForContact(maps, { website_domain: 'nope.com', clean_company_name: 'Home Depot' })[0].id).toBe('n');
    expect(matchReportsForContact(maps, { website_domain: null, clean_company_name: null })).toEqual([]);
  });
});

describe('createSwrCache — 过期后先返回旧值并后台刷新', () => {
  const deferred = <T,>() => {
    let resolve!: (v: T) => void;
    let reject!: (e: any) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  };

  it('首次加载时并发请求只触发一次 loader', async () => {
    const loader = vi.fn(async () => 'v1');
    const cache = createSwrCache(loader, 1000);
    const [a, b] = await Promise.all([cache.get(), cache.get()]);
    expect([a, b]).toEqual(['v1', 'v1']);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('TTL 内命中缓存，不再调用 loader', async () => {
    let t = 0;
    const loader = vi.fn(async () => 'v1');
    const cache = createSwrCache(loader, 1000, () => t);
    await cache.get();
    t = 999;
    await cache.get();
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('过期后立即返回旧值，后台刷新完成后返回新值', async () => {
    let t = 0;
    const d = deferred<string>();
    const loader = vi.fn().mockResolvedValueOnce('v1').mockReturnValueOnce(d.promise);
    const cache = createSwrCache<string>(loader, 1000, () => t);
    expect(await cache.get()).toBe('v1');
    t = 1500;
    expect(await cache.get()).toBe('v1'); // 不等待刷新
    expect(await cache.get()).toBe('v1'); // 刷新进行中不重复触发
    expect(loader).toHaveBeenCalledTimes(2);
    d.resolve('v2');
    await new Promise(r => setTimeout(r, 0)); // 等待后台刷新的 then 链执行完
    expect(await cache.get()).toBe('v2');
  });

  it('后台刷新失败时保留旧值', async () => {
    let t = 0;
    const loader = vi.fn().mockResolvedValueOnce('v1').mockRejectedValueOnce(new Error('db down'));
    const cache = createSwrCache<string>(loader, 1000, () => t);
    await cache.get();
    t = 2000;
    expect(await cache.get()).toBe('v1');
    await new Promise(r => setTimeout(r, 0));
    expect(await cache.get()).toBe('v1');
  });

  it('force: true 时同步等待最新数据', async () => {
    const loader = vi.fn().mockResolvedValueOnce('v1').mockResolvedValueOnce('v2');
    const cache = createSwrCache<string>(loader, 60_000);
    await cache.get();
    expect(await cache.get({ force: true })).toBe('v2');
  });

  it('无缓存时 loader 失败会抛出，且下次可重试', async () => {
    const loader = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce('ok');
    const cache = createSwrCache<string>(loader, 1000);
    await expect(cache.get()).rejects.toThrow('boom');
    expect(await cache.get()).toBe('ok');
  });
});
