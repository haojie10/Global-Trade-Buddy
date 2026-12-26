/**
 * 统一三要素（名称/别名 + 官网根域名 + 主市场国）实体消歧、任务命名与超链接兜底工具。
 * 与 company-insight-pro 的 publish_report.py (auto_link_entities) 保持同一套判定标准，
 * 彻底消除“前台不加链、后台误拦截裂变”的夹缝状态。
 */

import { extractSpecificCountries } from './country-helpers';

const MULTI_PART_TLDS = new Set([
  'co.uk', 'org.uk', 'me.uk', 'com.au', 'net.au', 'org.au',
  'co.nz', 'co.jp', 'ne.jp', 'or.jp', 'com.br', 'com.cn', 'net.cn',
  'org.cn', 'co.za', 'com.mx', 'com.ar', 'co.kr', 'com.tw', 'com.hk',
  'com.tr', 'org.tr', 'net.tr', 'com.pl', 'com.ua', 'com.sg', 'com.my',
  'co.id', 'com.vn', 'co.th', 'co.il', 'com.sa', 'com.eg', 'com.co',
  'com.pe', 'com.cl', 'com.ph', 'co.in', 'net.in', 'org.in',
]);

const SECOND_LEVEL_GENERIC = new Set([
  'co', 'com', 'org', 'net', 'gov', 'edu', 'ac', 'mil', 'ne', 'or', 'gr', 'go',
]);

const LEGAL_STOPWORDS = new Set([
  'ltd', 'inc', 'corp', 'llc', 'gmbh', 'ag', 'plc', 'sa', 'sas', 'bv',
  'se', 'co', 'group', 'gruppe', 'company', 'holdings', 'holding', 'international',
]);

/** 常见扩展国别英文/本土语别名 -> 中文标准国名（补充 country-helpers） */
const EXTRA_COUNTRY_ALIASES: Record<string, string> = {
  'de': '德国',
  'deutschland': '德国',
  'ger': '德国',
  'gb': '英国',
  'fr': '法国',
  'es': '西班牙',
  'espana': '西班牙',
  'it': '意大利',
  'italia': '意大利',
  'nl': '荷兰',
  'nederland': '荷兰',
  'pl': '波兰',
  'polska': '波兰',
  'at': '奥地利',
  'osterreich': '奥地利',
  'ch': '瑞士',
  'schweiz': '瑞士',
  'be': '比利时',
  'se': '瑞典',
  'sverige': '瑞典',
  'no': '挪威',
  'norge': '挪威',
  'dk': '丹麦',
  'danmark': '丹麦',
  'fi': '芬兰',
  'suomi': '芬兰',
  'ie': '爱尔兰',
  'pt': '葡萄牙',
  'gr': '希腊',
  'hu': '匈牙利',
  'cz': '捷克',
  'ro': '罗马尼亚',
  'ru': '俄罗斯',
  'ua': '乌克兰',
  'tr': '土耳其',
  'turkiye': '土耳其',
  'ca': '加拿大',
  'mx': '墨西哥',
  'br': '巴西',
  'brasil': '巴西',
  'ar': '阿根廷',
  'cl': '智利',
  'co': '哥伦比亚',
  'pe': '秘鲁',
  'au': '澳大利亚',
  'aus': '澳大利亚',
  'nz': '新西兰',
  'jp': '日本',
  'kr': '韩国',
  'cn': '中国',
  'sg': '新加坡',
  'vn': '越南',
  'th': '泰国',
  'id': '印度尼西亚',
  'my': '马来西亚',
  'ph': '菲律宾',
  'in': '印度',
  'sa': '沙特阿拉伯',
  'ae': '阿联酋',
  'il': '以色列',
  'za': '南非',
  'eg': '埃及',
  '美国本土': '美国',
  '澳洲': '澳大利亚',
};

/** 标准中文国名 -> 任务池英文国别标签（与《ALDI (US)》《Kaufland (Germany)》命名风格一致） */
const COUNTRY_TO_ENGLISH_LABEL: Record<string, string> = {
  '德国': 'Germany',
  '美国': 'US',
  '英国': 'UK',
  '法国': 'France',
  '奥地利': 'Austria',
  '瑞士': 'Switzerland',
  '意大利': 'Italy',
  '西班牙': 'Spain',
  '荷兰': 'Netherlands',
  '波兰': 'Poland',
  '比利时': 'Belgium',
  '瑞典': 'Sweden',
  '挪威': 'Norway',
  '芬兰': 'Finland',
  '丹麦': 'Denmark',
  '爱尔兰': 'Ireland',
  '葡萄牙': 'Portugal',
  '希腊': 'Greece',
  '匈牙利': 'Hungary',
  '捷克': 'Czech Republic',
  '罗马尼亚': 'Romania',
  '俄罗斯': 'Russia',
  '乌克兰': 'Ukraine',
  '克罗地亚': 'Croatia',
  '塞尔维亚': 'Serbia',
  '加拿大': 'Canada',
  '墨西哥': 'Mexico',
  '巴西': 'Brazil',
  '阿根廷': 'Argentina',
  '哥伦比亚': 'Colombia',
  '智利': 'Chile',
  '秘鲁': 'Peru',
  '中国': 'China',
  '日本': 'Japan',
  '韩国': 'South Korea',
  '新加坡': 'Singapore',
  '越南': 'Vietnam',
  '泰国': 'Thailand',
  '印度尼西亚': 'Indonesia',
  '马来西亚': 'Malaysia',
  '菲律宾': 'Philippines',
  '印度': 'India',
  '沙特阿拉伯': 'Saudi Arabia',
  '阿联酋': 'UAE',
  '土耳其': 'Turkey',
  '以色列': 'Israel',
  '澳大利亚': 'Australia',
  '新西兰': 'New Zealand',
  '南非': 'South Africa',
  '埃及': 'Egypt',
};

/**
 * 去除拉丁变音符并处理常见特殊字符（土耳其语 ı/İ、德语 ß、波兰语 ł）
 */
export function stripDiacritics(text: string): string {
  if (!text) return '';
  const replaced = text
    .replace(/ı/g, 'i')
    .replace(/İ/g, 'I')
    .replace(/ß/g, 'ss')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L');
  return replaced.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
}

/**
 * 提取 URL 或域名的根域名（完整兼容全球常见二级国家顶级域）
 */
export function extractApexDomain(urlOrDomain: string | null | undefined): string {
  if (!urlOrDomain) return '';
  let s = urlOrDomain.trim().toLowerCase();
  if (!s) return '';
  // 排除含空格的普通公司名误判为域名
  if (/\s/.test(s)) return '';
  if (!s.includes('://')) {
    s = 'http://' + s;
  }
  let host = '';
  try {
    host = new URL(s).hostname.toLowerCase();
  } catch {
    return '';
  }
  if (!host || !host.includes('.')) return '';
  if (host.startsWith('www.')) {
    host = host.slice(4);
  }
  const parts = host.split('.').filter(Boolean);
  if (parts.length < 2) return '';
  // 顶级域必须为合法纯字母（>=2 位），避免 "co. ltd" 或版本号误判
  const tld = parts[parts.length - 1];
  if (!/^[a-z]{2,}$/.test(tld)) return '';
  if (parts.length === 2) {
    return parts.join('.');
  }
  const lastTwo = parts.slice(-2).join('.');
  if (
    MULTI_PART_TLDS.has(lastTwo) ||
    (SECOND_LEVEL_GENERIC.has(parts[parts.length - 2]) && tld.length === 2)
  ) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

/**
 * 判断一个字符串（例如别名条目）本身是否是域名/网址，若是则返回根域名，否则返回空串
 */
export function extractDomainIfUrlLike(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    return extractApexDomain(trimmed);
  }
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(trimmed)) {
    return extractApexDomain(trimmed);
  }
  return '';
}

/**
 * 提取根域名主干（SLD），如 rewe-group.com -> rewegroup, korkmaz.com.tr -> korkmaz
 */
export function extractDomainSld(apexDomain: string): string {
  if (!apexDomain) return '';
  return apexDomain.split('.')[0].replace(/-/g, '').toLowerCase();
}

/**
 * 判断两个非空根域名是否可判定为同一企业关联域名：
 * 1. 根域名完全相同；
 * 2. 主干 SLD 相同或存在明确包含关系（较短主干 >= 4 字符）；
 * 3. 一方为品牌多词缩写域名（如 LC Waikiki -> lcw.com）且另一方包含品牌主干。
 */
export function areDomainsCompatible(
  domainA: string,
  domainB: string,
  entityNorm = ''
): boolean {
  if (!domainA || !domainB) return true;
  if (domainA === domainB) return true;

  const sldA = extractDomainSld(domainA);
  const sldB = extractDomainSld(domainB);
  if (sldA && sldB) {
    if (sldA === sldB) return true;
    const [shortSld, longSld] = sldA.length <= sldB.length ? [sldA, sldB] : [sldB, sldA];
    if (shortSld.length >= 4 && longSld.includes(shortSld)) {
      return true;
    }

    const words = entityNorm.split(/\s+/).filter(Boolean);
    if (words.length >= 2) {
      const fullCompact = words.join('');
      const abbrevCandidates = new Set([
        words.map(w => w[0]).join(''),
        words[0] + words.slice(1).map(w => w[0]).join(''),
      ]);
      if (
        (abbrevCandidates.has(sldA) && sldA.length >= 2 && (sldB.includes(fullCompact) || fullCompact.includes(sldB))) ||
        (abbrevCandidates.has(sldB) && sldB.length >= 2 && (sldA.includes(fullCompact) || fullCompact.includes(sldA)))
      ) {
        return true;
      }
    }
  }

  return false;
}

/**
 * 剥除括号及其内部注释，如 'ALDI (US)' -> 'ALDI', 'VitrA (Eczacıbaşı)' -> 'VitrA'
 */
export function stripParentheses(name: string): string {
  if (!name) return '';
  return name.replace(/\s*[\(\[（][^)\]）]*[\)\]）]/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * 标准化单个国家/区域词为中文标准国家名（若非具体国家则返回空串）
 */
export function normalizeSingleCountry(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const foldedLower = stripDiacritics(trimmed).toLowerCase();
  if (EXTRA_COUNTRY_ALIASES[foldedLower]) {
    return EXTRA_COUNTRY_ALIASES[foldedLower];
  }
  if (EXTRA_COUNTRY_ALIASES[trimmed]) {
    return EXTRA_COUNTRY_ALIASES[trimmed];
  }
  const extracted = extractSpecificCountries(trimmed);
  if (extracted.length > 0) {
    const first = extracted[0];
    const firstFolded = stripDiacritics(first).toLowerCase();
    return EXTRA_COUNTRY_ALIASES[firstFolded] || EXTRA_COUNTRY_ALIASES[first] || first;
  }
  return '';
}

/**
 * 提取文本/区域字符串中的全部标准化具体国家列表（自动剔除全球/大洲等泛区域词，支持中英文）
 */
export function extractNormalizedCountries(
  regionStr?: string | null,
  fallbackTitle?: string | null
): string[] {
  const result: string[] = [];
  const pushUnique = (c: string) => {
    if (c && !result.includes(c)) result.push(c);
  };

  if (regionStr) {
    const rawTokens = regionStr.split(/[,，/;；、|]+/).map(s => s.trim()).filter(Boolean);
    for (const token of rawTokens) {
      const norm = normalizeSingleCountry(token);
      if (norm) pushUnique(norm);
    }
  }

  // 若 market_region 为空或仅含“全球/欧洲”等大区词，从标题/名称的括号中兜底提取国别（如 "ALDI (US)"）
  if (result.length === 0 && fallbackTitle) {
    const parenMatches = fallbackTitle.matchAll(/[\(\[（]([^)\]）]+)[\)\]）]/g);
    for (const m of Array.from(parenMatches)) {
      const innerTokens = m[1].split(/[,，/;；、|\s]+/).map(s => s.trim()).filter(Boolean);
      for (const t of innerTokens) {
        // 仅接受词典中明确可识别为国别的词，防止把子公司/母公司名当作国家名
        const folded = stripDiacritics(t).toLowerCase();
        if (EXTRA_COUNTRY_ALIASES[folded] || COUNTRY_TO_ENGLISH_LABEL[t]) {
          pushUnique(EXTRA_COUNTRY_ALIASES[folded] || t);
        } else {
          // 也尝试识别英文全称国家名（如 Germany / United States）
          const byHelper = extractSpecificCountries(t);
          if (byHelper.length > 0 && COUNTRY_TO_ENGLISH_LABEL[byHelper[0]]) {
            pushUnique(byHelper[0]);
          }
        }
      }
    }
  }

  return result;
}

export interface CountryMatchResult {
  matched: boolean;
  /** 双方是否都具备具体国家可供严格比对 */
  specificCompared: boolean;
  countriesA: string[];
  countriesB: string[];
}

/**
 * 严格比对两个国家/市场区域是否匹配。
 * - primaryOnlyB = true：仅比对 B 的主市场国（首个具体国家），对应 Tier 2 规则；
 * - primaryOnlyB = false：只要双方具体国家存在交集即匹配，对应 Tier 1 规则；
 * - 若任一方无具体国家（如为空或“全球”），不视为冲突（matched: true, specificCompared: false）。
 */
export function matchCountries(
  countryA?: string | null,
  regionB?: string | null,
  options: { primaryOnlyB?: boolean; fallbackTitleA?: string | null; fallbackTitleB?: string | null } = {}
): CountryMatchResult {
  const countriesA = extractNormalizedCountries(countryA, options.fallbackTitleA);
  const countriesB = extractNormalizedCountries(regionB, options.fallbackTitleB);

  if (countriesA.length === 0 || countriesB.length === 0) {
    return { matched: true, specificCompared: false, countriesA, countriesB };
  }

  const targetB = options.primaryOnlyB ? [countriesB[0]] : countriesB;
  const setB = new Set(targetB);
  const matched = countriesA.some(c => setB.has(c));

  return {
    matched,
    specificCompared: true,
    countriesA,
    countriesB,
  };
}

/**
 * 提取纯主体名并标准化（剥除报告标题后缀、法律后缀、变音符与标点），用于全等匹配
 */
export function normalizeEntityName(name: string | null | undefined): string {
  if (!name) return '';
  let s = stripDiacritics(name);
  s = s.replace(/\s*[-—–|]?\s*360°?\s*(企业)?战略情报报告.*$/i, '');
  s = s.replace(
    /(?<![a-zA-Z0-9])(AG|GmbH\s*&\s*Co\.?\s*KG|GmbH|LLC|Inc\.?|Ltd\.?\s*Sti\.?|Ltd\.?|Corp\.?|Corporation|PLC|SA|SAS|BV|B\.V\.|SE|S\.A\.B\.?|Co\.,\s*Ltd\.?|S\.p\.A\.?|S\.r\.l\.?|Pty\s*Ltd\.?|Pty\s*Limited|Co\.?|Sp\.\s*z\s*o\.\s*o\.?|Sp\s*z\s*o\s*o|Spzoo|Spolka\s*z\s*o\s*o|s\.r\.o\.?|sro|A\.S\.?|AS|San\.\s*Tic\.?|oHG)(?![a-zA-Z0-9])/gi,
    ''
  );
  s = s.replace(/['’`"“”]/g, '');
  s = s.replace(/[\(\)\[\]（）\-—_,\.&+/\\:]/g, ' ');
  return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * 去除集团/控股后缀（Group / Gruppe / Holding / Holdings），用于“简称 vs 集团全称”强约束对齐
 */
export function stripGroupSuffix(normName: string): string {
  if (!normName) return '';
  const stripped = normName
    .replace(/\s+(group|gruppe|holdings|holding|international)$/i, '')
    .trim();
  return stripped.length >= 2 ? stripped : normName;
}

/**
 * 去除名称末尾可能附带的常见域名后缀（如 "rewe.de" -> "rewe"）
 */
function stripTrailingTld(name: string): string {
  return name
    .replace(/\.(com\.tr|com\.pl|co\.uk|com\.cn|com\.au|com|ch|pl|de|ie|by|ru|fr|uk|eu|net|org|tr|us|nl|at|es|it)$/i, '')
    .trim();
}

function buildNameNormSets(names: string[]): { exact: Set<string>; groupStripped: Set<string> } {
  const exact = new Set<string>();
  const groupStripped = new Set<string>();

  for (const raw of names) {
    if (!raw) continue;
    const primary = stripParentheses(raw);
    const noTld = stripTrailingTld(primary || raw);
    for (const cand of [raw, primary, noTld]) {
      const norm = normalizeEntityName(cand);
      if (norm && norm.length >= 2 && !LEGAL_STOPWORDS.has(norm)) {
        exact.add(norm);
        const gs = stripGroupSuffix(norm);
        if (gs && gs.length >= 2 && !LEGAL_STOPWORDS.has(gs)) {
          groupStripped.add(gs);
        }
      }
    }
  }

  return { exact, groupStripped };
}

function intersectSets(a: Set<string>, b: Set<string>): string | null {
  for (const item of a) {
    if (b.has(item)) return item;
  }
  return null;
}

export interface CompetitorCandidate {
  name: string;
  rawName?: string;
  country?: string;
  website?: string;
}

export interface ReportCandidate {
  id: string;
  title: string;
  primaryCompany?: string | null;
  marketRegion?: string | null;
  website?: string | null;
  aliases?: string[] | null;
}

export interface EntityMatchDecision {
  matched: boolean;
  tier: 1 | 2 | null;
  reason: string;
  /** 名称/别名命中但双方属于不同具体国家市场（应禁止拦截并裂变带国别任务） */
  sameNameDifferentCountry: boolean;
}

/**
 * 三要素统一判定：判断竞品与已有客户报告是否为同一实体。
 * - Tier 1：根域名（含别名中登记的子品牌域名）100% 一致，且国家区域无冲突；
 * - Tier 2：名称/别名标准化全等（或在同国+域名兼容强约束下的简称/集团名对齐），且主市场国一致、域名兼容；
 * - 跨国隔离：名称命中但主市场国不同且根域名不同，严格返回 matched=false, sameNameDifferentCountry=true。
 */
export function matchCompetitorToReport(
  comp: CompetitorCandidate,
  report: ReportCandidate
): EntityMatchDecision {
  const compDomain = extractApexDomain(comp.website);
  const compNameSources = [comp.rawName || '', comp.name].filter(Boolean);
  const compNorms = buildNameNormSets(compNameSources);

  // 收集报告侧全部名称（主公司、标题、普通别名）与全部关联根域名（主官网 + 别名中登记的域名）
  const repDomains = new Set<string>();
  const primaryRepDomain = extractApexDomain(report.website);
  if (primaryRepDomain) repDomains.add(primaryRepDomain);

  const repTextNames: string[] = [];
  if (report.primaryCompany) repTextNames.push(report.primaryCompany);
  if (report.title) repTextNames.push(report.title);

  for (const alias of report.aliases || []) {
    if (!alias || !alias.trim()) continue;
    const aliasDomain = extractDomainIfUrlLike(alias);
    if (aliasDomain) {
      repDomains.add(aliasDomain);
    } else {
      repTextNames.push(alias);
    }
  }

  const repNorms = buildNameNormSets(repTextNames);

  const anyCountry = matchCountries(comp.country, report.marketRegion, {
    primaryOnlyB: false,
    fallbackTitleA: comp.rawName || comp.name,
    fallbackTitleB: report.title,
  });
  const primaryCountry = matchCountries(comp.country, report.marketRegion, {
    primaryOnlyB: true,
    fallbackTitleA: comp.rawName || comp.name,
    fallbackTitleB: report.title,
  });

  // Tier 1: 根域名完全一致（含别名子品牌域名）+ 区域无冲突
  if (compDomain && repDomains.has(compDomain) && anyCountry.matched) {
    return {
      matched: true,
      tier: 1,
      reason: `Tier 1: 根域名完全一致 (${compDomain}) 且区域无冲突`,
      sameNameDifferentCountry: false,
    };
  }

  const exactHit = intersectSets(compNorms.exact, repNorms.exact);
  const groupHit = exactHit ? null : intersectSets(compNorms.groupStripped, repNorms.groupStripped);
  const matchedNorm = exactHit || groupHit;

  if (!matchedNorm) {
    return {
      matched: false,
      tier: null,
      reason: '名称/别名与根域名均不匹配',
      sameNameDifferentCountry: false,
    };
  }

  // 主市场国冲突拦截（如 ALDI|德国 vs ALDI (US) 美国）
  if (primaryCountry.specificCompared && !primaryCountry.matched) {
    return {
      matched: false,
      tier: null,
      reason: `跨国隔离: 竞品国家 (${primaryCountry.countriesA.join('/')}) ≠ 报告主市场国 (${primaryCountry.countriesB[0]})`,
      sameNameDifferentCountry: true,
    };
  }

  // 域名兼容性校验（双方均有根域名时，必须至少有一个关联根域名兼容）
  let domainCompatible = true;
  if (compDomain && repDomains.size > 0) {
    domainCompatible = Array.from(repDomains).some(d =>
      areDomainsCompatible(compDomain, d, matchedNorm)
    );
    if (!domainCompatible) {
      return {
        matched: false,
        tier: null,
        reason: `域名不兼容: ${compDomain} vs ${Array.from(repDomains).join(',')}`,
        sameNameDifferentCountry: false,
      };
    }
  }

  // 若仅通过去 Group/Holding 后缀命中（非直接别名/全称命中），要求同具体国家或强域名兼容，防止误合并
  if (!exactHit && groupHit) {
    const hasBothDomainsCompatible = Boolean(compDomain && repDomains.size > 0 && domainCompatible);
    const hasSameSpecificCountry = primaryCountry.specificCompared && primaryCountry.matched;
    if (!hasSameSpecificCountry && !hasBothDomainsCompatible) {
      return {
        matched: false,
        tier: null,
        reason: '仅集团简称相似且缺乏同国或同源域名佐证',
        sameNameDifferentCountry: false,
      };
    }
  }

  return {
    matched: true,
    tier: 2,
    reason: exactHit
      ? `Tier 2: 名称/别名命中 (${exactHit}) 且主市场国与域名兼容`
      : `Tier 2: 集团简称对齐 (${groupHit}) 且主市场国与域名兼容`,
    sameNameDifferentCountry: false,
  };
}

export interface TaskCandidate {
  id: string;
  seq_no: number;
  company_name: string;
  country?: string | null;
  website?: string | null;
  status: string;
}

/**
 * 三要素统一判定：判断竞品与任务池中已有任务是否为同一待调研目标。
 * 保留同国同主体/同域名防重（如 EDEKA），但绝不让跨国不同域名任务互相拦截（如 ALDI US vs ALDI 德国）。
 */
export function matchCompetitorToTask(
  comp: CompetitorCandidate,
  task: TaskCandidate
): EntityMatchDecision {
  return matchCompetitorToReport(comp, {
    id: task.id,
    title: task.company_name,
    primaryCompany: task.company_name,
    marketRegion: task.country || null,
    website: task.website || null,
    aliases: [],
  });
}

/**
 * 在存在跨国同名冲突时，为新裂变任务自动附加国别标识（如 "ALDI" + "德国" -> "ALDI (Germany)"）。
 * 若名称本身已含括号国别，则保持原样不重复拼接。
 */
export function formatTaskCompanyNameWithCountry(
  companyName: string,
  country?: string | null
): string {
  const clean = companyName.trim();
  if (!clean) return clean;

  // 若原名括号中已包含国别，直接保留
  const existingCountriesInName = extractNormalizedCountries(null, clean);
  if (existingCountriesInName.length > 0) {
    return clean;
  }

  const countries = extractNormalizedCountries(country);
  if (countries.length === 0) {
    return clean;
  }

  const primaryCountry = countries[0];
  const label = COUNTRY_TO_ENGLISH_LABEL[primaryCountry] || primaryCountry;
  return `${clean} (${label})`;
}

/**
 * 从 HTML head 中提取指定 meta content
 */
export function extractHeadMeta(html: string | null | undefined, name: string): string {
  if (!html) return '';
  const match = html.match(
    new RegExp(`<meta[^>]*?name=["']${name}["'][^>]*?content=(["'])([\\s\\S]*?)\\1`, 'i')
  );
  if (match) return match[2].trim();
  const matchRev = html.match(
    new RegExp(`<meta[^>]*?content=(["'])([\\s\\S]*?)\\1[^>]*?name=["']${name}["']`, 'i')
  );
  if (matchRev) return matchRev[2].trim();
  return '';
}

/**
 * 将 meta company_aliases 字符串切分为规范化别名数组（保留域名/URL 型别名，避免误切 https://）
 */
export function splitAliasesMeta(rawAliases: string | null | undefined): string[] {
  if (!rawAliases) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  // 仅在逗号、竖线、分号、换行，或非 URL 的独立斜杠上切分（不破坏 https://example.com）
  const parts = rawAliases.split(/[,，|;；\n]+|(?<!https?:)(?<!\/)\/(?!\/)/i);
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(trimmed);
    }
  }
  return result;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function foldWithIndexMap(text: string): { folded: string; indexMap: [number, number][] } {
  const foldedChars: string[] = [];
  const indexMap: [number, number][] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const folded = stripDiacritics(ch);
    for (let j = 0; j < folded.length; j++) {
      foldedChars.push(folded[j]);
      indexMap.push([i, i + 1]);
    }
  }
  return { folded: foldedChars.join(''), indexMap };
}

function buildDisplayPatterns(rawEntity: string, primaryEntity: string): RegExp[] {
  const candidates: string[] = [];
  for (const cand of [rawEntity, primaryEntity]) {
    const c = stripDiacritics((cand || '').trim());
    if (c && c.replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '').length >= 2 && !candidates.includes(c)) {
      candidates.push(c);
    }
  }
  return candidates.map(
    c => new RegExp(`(?<![a-zA-Z0-9])${escapeRegExp(c)}(?![a-zA-Z0-9])`, 'i')
  );
}

function injectLinksInSegment(
  segmentHtml: string,
  displayPatterns: RegExp[],
  repUrl: string,
  repTitle: string,
  maxLinks: number
): { html: string; injected: number } {
  if (maxLinks <= 0 || !segmentHtml) {
    return { html: segmentHtml, injected: 0 };
  }

  const tokens = segmentHtml.split(/(<[^>]+>)/g);
  let inSkipTag = 0;
  let injected = 0;

  for (let i = 0; i < tokens.length; i++) {
    if (injected >= maxLinks) break;
    const token = tokens[i];
    if (!token) continue;

    if (token.startsWith('<')) {
      const tagMatch = token.match(/^<(\/)?([a-zA-Z0-9]+)/);
      if (tagMatch) {
        const isClosing = Boolean(tagMatch[1]);
        const tagName = tagMatch[2].toLowerCase();
        if (tagName === 'a' || tagName === 'script' || tagName === 'style' || tagName === 'button') {
          inSkipTag = isClosing ? Math.max(0, inSkipTag - 1) : inSkipTag + 1;
        }
      }
    } else if (inSkipTag === 0) {
      const { folded, indexMap } = foldWithIndexMap(token);
      for (const pat of displayPatterns) {
        const m = folded.match(pat);
        if (m && m.index !== undefined) {
          const start = m.index;
          const end = start + m[0].length;
          if (start < indexMap.length && end - 1 < indexMap.length) {
            const origStart = indexMap[start][0];
            const origEnd = indexMap[end - 1][1];
            const matchedText = token.slice(origStart, origEnd);
            const safeTitle = repTitle.replace(/"/g, '&quot;');
            const linkHtml =
              `<a href="${repUrl}" target="_blank" rel="noopener noreferrer" ` +
              `class="text-[#ff641e] hover:underline font-semibold inline-flex items-center gap-0.5" ` +
              `title="点击查阅平台已收录报告：《${safeTitle}》">${matchedText} ` +
              `<i data-lucide="external-link" size="11" class="inline opacity-80"></i></a>`;
            tokens[i] = token.slice(0, origStart) + linkHtml + token.slice(origEnd);
            injected += 1;
            break;
          }
        }
      }
    }
  }

  return { html: tokens.join(''), injected };
}

export interface LinkBackfillTarget {
  competitor: string;
  rawCompetitor?: string;
  reportId: string;
  reportTitle: string;
  reportUrl: string;
  /** 是否优先在“竞品对比与市场定位”卡片区注入第 1 处链接（竞品默认 true，供应商/母姐妹公司传 false） */
  preferCompetitorSection?: boolean;
}

/**
 * 后端超链接兜底替换：当竞品或关联企业（供应商/母公司/姐妹公司）已由后端消歧命中平台既有报告、
 * 但正文尚未包含该报告超链接时，安全地在正文纯文本节点中补注平台报告跳转链接
 * （跳过 <head> 及 <a>/<script>/<style>/<button>）。
 */
export function injectMissingCompetitorLinks(
  htmlContent: string,
  targets: LinkBackfillTarget[]
): { html: string; injectedReportIds: string[]; totalInjected: number } {
  if (!htmlContent || targets.length === 0) {
    return { html: htmlContent, injectedReportIds: [], totalInjected: 0 };
  }

  const headMatch = htmlContent.match(/(<head[\s\S]*?<\/head>)/i);
  const headPart = headMatch && headMatch.index !== undefined
    ? htmlContent.slice(0, headMatch.index + headMatch[0].length)
    : '';
  let bodyPart = headMatch && headMatch.index !== undefined
    ? htmlContent.slice(headMatch.index + headMatch[0].length)
    : htmlContent;

  const injectedReportIds: string[] = [];
  let totalInjected = 0;

  for (const target of targets) {
    if (!target.reportId || !target.reportUrl) continue;
    // 若正文已包含该报告链接，严格跳过不重复注入
    if (bodyPart.includes(target.reportId) || bodyPart.includes(target.reportUrl)) {
      continue;
    }

    const rawName = target.rawCompetitor || target.competitor;
    const primaryName = stripParentheses(rawName);
    const displayPatterns = buildDisplayPatterns(rawName, primaryName);
    if (displayPatterns.length === 0) continue;

    let entityInjected = 0;
    const preferCompSection = target.preferCompetitorSection !== false;

    // 竞品优先在“竞品对比与市场定位”卡片区注入 1 处；供应商/母公司/姐妹公司按正文自然顺序注入
    if (preferCompSection) {
      const compAnchor = bodyPart.match(/(竞品对比与市场定位[\s\S]*?)(?=<section\b|<!--\s*═+|$)/);
      if (compAnchor && compAnchor.index !== undefined) {
        const cStart = compAnchor.index;
        const cEnd = cStart + compAnchor[1].length;
        const segRes = injectLinksInSegment(
          bodyPart.slice(cStart, cEnd),
          displayPatterns,
          target.reportUrl,
          target.reportTitle,
          1
        );
        if (segRes.injected > 0) {
          bodyPart = bodyPart.slice(0, cStart) + segRes.html + bodyPart.slice(cEnd);
          entityInjected += segRes.injected;
        }
      }
    }

    const remaining = 2 - entityInjected;
    if (remaining > 0) {
      const fullRes = injectLinksInSegment(
        bodyPart,
        displayPatterns,
        target.reportUrl,
        target.reportTitle,
        remaining
      );
      if (fullRes.injected > 0) {
        bodyPart = fullRes.html;
        entityInjected += fullRes.injected;
      }
    }

    if (entityInjected > 0) {
      injectedReportIds.push(target.reportId);
      totalInjected += entityInjected;
    }
  }

  return {
    html: headPart + bodyPart,
    injectedReportIds,
    totalInjected,
  };
}
