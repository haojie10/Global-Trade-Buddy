/**
 * 国家与大区辅助处理工具
 */

export const CONTINENT_NAMES = [
  '欧洲', '欧洲区', '欧陆',
  '北美洲', '北美', '北美地区',
  '南美洲', '南美', '南美地区', '拉丁美洲', '拉美',
  '亚洲', '亚太', '东亚', '东南亚', '南亚', '中亚', '西亚',
  '大洋洲', '澳洲',
  '非洲', '北非', '西非',
  '中东', '中东地区',
  '全球', '全球市场', '海外', '国际'
];

// 用于图谱同国家判定时严格剔除的大洲、大区、全球及泛区域词（小写）
const NON_COUNTRY_REGION_TOKENS = new Set([
  ...CONTINENT_NAMES.map(s => s.toLowerCase()),
  '欧美', '欧美地区', '中东欧', '西欧', '东欧', '北欧', '南欧', '中欧',
  '美洲', '欧盟', '俄语区', '独联体', '亚太区', '亚太地区', '东非', '中非', '多国', '未知',
  'global', 'worldwide', 'world', 'international', 'overseas',
  'europe', 'eu', 'european union', 'north america', 'south america',
  'latin america', 'latam', 'americas', 'asia', 'asia-pacific', 'asia pacific',
  'apac', 'emea', 'middle east', 'africa', 'oceania', 'southeast asia',
  'cis', 'dach', 'benelux', 'nordics'
]);

// 常见英文国家名 -> 系统标准中文国家名映射（避免中英文混标漏匹配）
const COUNTRY_NAME_ALIASES: Record<string, string> = {
  'germany': '德国',
  'united states': '美国',
  'usa': '美国',
  'us': '美国',
  'u.s.': '美国',
  'u.s.a.': '美国',
  'america': '美国',
  'united kingdom': '英国',
  'uk': '英国',
  'u.k.': '英国',
  'britain': '英国',
  'great britain': '英国',
  'england': '英国',
  'france': '法国',
  'austria': '奥地利',
  'switzerland': '瑞士',
  'italy': '意大利',
  'spain': '西班牙',
  'netherlands': '荷兰',
  'holland': '荷兰',
  'poland': '波兰',
  'belgium': '比利时',
  'sweden': '瑞典',
  'norway': '挪威',
  'finland': '芬兰',
  'denmark': '丹麦',
  'ireland': '爱尔兰',
  'portugal': '葡萄牙',
  'greece': '希腊',
  'hungary': '匈牙利',
  'czech republic': '捷克',
  'czechia': '捷克',
  'romania': '罗马尼亚',
  'russia': '俄罗斯',
  'ukraine': '乌克兰',
  'croatia': '克罗地亚',
  'serbia': '塞尔维亚',
  'canada': '加拿大',
  'mexico': '墨西哥',
  'brazil': '巴西',
  'argentina': '阿根廷',
  'colombia': '哥伦比亚',
  'chile': '智利',
  'peru': '秘鲁',
  'china': '中国',
  'japan': '日本',
  'south korea': '韩国',
  'korea': '韩国',
  'singapore': '新加坡',
  'vietnam': '越南',
  'thailand': '泰国',
  'indonesia': '印度尼西亚',
  'malaysia': '马来西亚',
  'philippines': '菲律宾',
  'india': '印度',
  'saudi arabia': '沙特阿拉伯',
  'uae': '阿联酋',
  'united arab emirates': '阿联酋',
  'turkey': '土耳其',
  'israel': '以色列',
  'australia': '澳大利亚',
  'new zealand': '新西兰',
  'south africa': '南非',
  'egypt': '埃及',
  'nigeria': '尼日利亚',
  'morocco': '摩洛哥',
  'kenya': '肯尼亚',
};

/**
 * 严格提取具体国家列表（用于图谱同国家交集判断）：
 * - 合并 market_region 字符串与关联表 countries 数组
 * - 归一化常见英文国家名为中文标准名
 * - 严格剔除全球/大洲/泛区域词，若无具体国家则返回空数组（绝不兜底保留全球或大洲）
 */
export function extractSpecificCountries(
  marketRegion?: string | null,
  extraCountries?: string[] | null
): string[] {
  const rawTokens: string[] = [];

  if (marketRegion && typeof marketRegion === 'string') {
    rawTokens.push(...marketRegion.split(/[,，/|;；]/));
  }
  if (Array.isArray(extraCountries)) {
    for (const c of extraCountries) {
      if (typeof c === 'string') {
        rawTokens.push(...c.split(/[,，/|;；]/));
      }
    }
  }

  const result = new Set<string>();
  for (const token of rawTokens) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (NON_COUNTRY_REGION_TOKENS.has(lower)) continue;

    const normalized = COUNTRY_NAME_ALIASES[lower] || trimmed;
    if (NON_COUNTRY_REGION_TOKENS.has(normalized.toLowerCase())) continue;

    result.add(normalized);
  }

  return Array.from(result);
}

/**
 * 从区域输入列表中只提取具体国家名称，排除大洲/大区等宏观词汇
 * 例如: ['英国', '欧洲'] -> ['英国']
 * 例如: ['美国', '北美'] -> ['美国']
 * 例如: '英国, 欧洲' -> ['英国']
 */
export function filterCountriesOnly(inputs: string[] | string | undefined | null): string[] {
  if (!inputs) return [];

  let list: string[] = [];
  if (typeof inputs === 'string') {
    list = inputs.split(/,|，|\/|\||;|；|\s+/).map(s => s.trim()).filter(Boolean);
  } else if (Array.isArray(inputs)) {
    list = inputs.flatMap(item => 
      typeof item === 'string' 
        ? item.split(/,|，|\/|\||;|；|\s+/).map(s => s.trim()).filter(Boolean)
        : []
    );
  }

  // 1. 过滤掉完全匹配大区/大洲名称的词
  const countryCandidates = list.filter(item => {
    return !CONTINENT_NAMES.includes(item);
  });

  // 如果过滤后有具体的国家候选词，去重并返回国家列表
  if (countryCandidates.length > 0) {
    return Array.from(new Set(countryCandidates));
  }

  // 如果原本只有大区词（例如只填写了“全球”或“欧洲”），作为兜底保留
  return Array.from(new Set(list));
}
