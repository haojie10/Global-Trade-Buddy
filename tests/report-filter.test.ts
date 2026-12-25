import { describe, it, expect } from 'vitest';
import { filterReports, PlatformReport } from '../components/ReportList';

describe('Report Filter Helper Logic', () => {
  const mockReports: PlatformReport[] = [
    { id: '1', title: 'Walmart - 360° 企业战略情报报告', category: 'customer', market_region: '北美', summary: '全球零售巨头', industries: '家居用品', isUnlocked: true },
    { id: '2', title: '德国刹车片行业分析', category: 'product', market_region: '欧盟', summary: '德国工业分析', industries: '汽车配件', isUnlocked: false },
    { id: '3', title: '全球大豆市场', category: 'product', market_region: '全球', summary: '全球大豆分析', industries: '食品', isUnlocked: true },
    { id: '4', title: 'Acme Corp - 360° 企业战略情报报告', category: 'customer', market_region: '美国', summary: '长期向 Walmart 供货并销售舞台灯光与刹车片', industries: '汽车配件, 照明产品', isUnlocked: false },
    { id: '5', title: '美国 Walmart 空气炸锅渠道调研报告', category: 'product', market_region: '美国', summary: 'Walmart 渠道空气炸锅洞察', industries: '家用电器', isUnlocked: false },
  ];

  it('搜产品/行业词时仅返回品类分析，不带出摘要提及的客户洞察', () => {
    const result = filterReports(mockReports, '汽配', 'All', 'All', 'All');
    expect(result.map(r => r.id)).toEqual(['2']);
  });

  it('搜公司名时不带出摘要提及的其他公司，且公司本尊排在渠道品类报告之前', () => {
    const result = filterReports(mockReports, 'walmart', 'All', 'All', 'All');
    expect(result.map(r => r.id)).toEqual(['1', '5']);
  });

  it('should filter by category', () => {
    const result = filterReports(mockReports, '', 'customer', 'All', 'All');
    expect(result.map(r => r.id)).toEqual(['1', '4']);
  });

  it('should filter by region including "全球"', () => {
    const result = filterReports(mockReports, '', 'All', '北美', 'All');
    expect(result.map(r => r.id)).toEqual(expect.arrayContaining(['1', '3', '4', '5']));
  });

  it('should filter by industry without matching summary noise', () => {
    const resultAuto = filterReports(mockReports, '', 'All', 'All', '汽车配件');
    expect(resultAuto.map(r => r.id)).toEqual(['2', '4']);

    const resultFood = filterReports(mockReports, '', 'All', 'All', '食品');
    expect(resultFood.map(r => r.id)).toEqual(['3']);

    const resultNone = filterReports(mockReports, '', 'All', 'All', '办公文具');
    expect(resultNone).toHaveLength(0);
  });

  it('should combine multiple filters simultaneously', () => {
    const result = filterReports(mockReports, '德国 刹车片', 'product', '欧盟', '汽车配件');
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('2');
  });
});
