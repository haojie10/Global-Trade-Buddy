import { STANDARD_CATEGORIES, CATEGORY_KEYWORDS_MAP } from './category-mapper';
import { ADMIN_STANDARD_COUNTRIES, normalizeRegionName } from './region-country-mapper';

export type SearchTokenKind = 'region' | 'industry' | 'product' | 'general';

export interface ParsedSearchToken {
  raw: string;
  lower: string;
  compact: string;
  kind: SearchTokenKind;
  variants: string[];
  compactVariants: string[];
  regexPatterns: string[];
  negativePhrases: string[];
  regionTokens: string[];
  matchedIndustries: string[];
}

export interface ParsedSearchIntent {
  rawQuery: string;
  normalizedQuery: string;
  compactFullQuery: string;
  fullCompactVariants: string[];
  fullTextVariants: string[];
  tokens: ParsedSearchToken[];
  hasProductOrIndustryIntent: boolean;
  hasGeneralIntent: boolean;
  autoCategoryLock: 'product' | null;
}

export interface LocalSearchableReport {
  title: string;
  category: string;
  market_region?: string;
  industries?: string;
  primaryEntityName?: string;
  primaryAliases?: string[];
}

const MAX_QUERY_LENGTH = 100;
const MAX_TOKENS = 5;

const EXTRA_REGION_EXPANSIONS: Record<string, string[]> = {
  北美洲: ['北美', '北美洲', '美国', '加拿大', '墨西哥'],
  北美: ['北美', '北美洲', '美国', '加拿大', '墨西哥'],
  南美洲: ['南美', '南美洲', '巴西', '阿根廷', '哥伦比亚', '智利', '秘鲁'],
  南美: ['南美', '南美洲', '巴西', '阿根廷', '哥伦比亚', '智利', '秘鲁'],
  欧洲: ['欧洲', '欧盟', '西欧', '东欧', '北欧', '南欧', '中欧'],
  欧盟: ['欧洲', '欧盟'],
  东南亚: ['东南亚', '新加坡', '越南', '泰国', '印度尼西亚', '马来西亚', '菲律宾'],
  中东: ['中东', '沙特阿拉伯', '阿联酋', '土耳其', '以色列', '卡塔尔', '科威特'],
  亚洲: ['亚洲'],
  大洋洲: ['大洋洲', '澳大利亚', '新西兰'],
  澳洲: ['澳大利亚', '大洋洲'],
  非洲: ['非洲'],
  拉美: ['南美洲', '南美', '墨西哥', '巴西', '阿根廷', '智利', '哥伦比亚'],
  北美地区: ['北美', '北美洲', '美国', '加拿大', '墨西哥'],
  美东: ['美国'],
  美西: ['美国'],
  usa: ['美国'],
  us: ['美国'],
  uk: ['英国'],
  germany: ['德国'],
  france: ['法国'],
  italy: ['意大利'],
  spain: ['西班牙'],
  canada: ['加拿大'],
  australia: ['澳大利亚'],
  japan: ['日本'],
  korea: ['韩国'],
  mexico: ['墨西哥'],
  brazil: ['巴西'],
  poland: ['波兰'],
  netherlands: ['荷兰'],
  russia: ['俄罗斯'],
};

/** 行业大类简称 -> 54 标准大类名称 */
const INDUSTRY_ALIASES: Record<string, string[]> = {
  照明: ['照明产品'],
  灯具: ['照明产品'],
  lighting: ['照明产品'],
  家电: ['家用电器'],
  小家电: ['家用电器'],
  大家电: ['家用电器'],
  白电: ['家用电器'],
  电子: ['电子消费品及信息产品', '电子电气产品'],
  消费电子: ['电子消费品及信息产品'],
  数码: ['电子消费品及信息产品'],
  '3c': ['电子消费品及信息产品'],
  电气: ['电子电气产品'],
  电工: ['电子电气产品'],
  汽配: ['汽车配件'],
  五金工具: ['五金', '工具'],
  建材: ['建筑及装饰材料'],
  卫浴: ['卫浴设备'],
  餐厨: ['餐厨器皿'],
  厨具: ['餐厨器皿'],
  餐具: ['餐厨器皿'],
  家居: ['家居用品', '家居装饰品'],
  家装: ['家居装饰品', '建筑及装饰材料'],
  装饰品: ['家居装饰品'],
  家纺: ['家用纺织品'],
  床品: ['家用纺织品'],
  纺织: ['纺织原料面料', '家用纺织品'],
  地毯: ['地毯及挂毯'],
  陶瓷: ['日用陶瓷', '工艺陶瓷'],
  玻璃: ['玻璃工艺品'],
  礼品: ['礼品及赠品'],
  节日: ['节日用品'],
  节庆: ['节日用品'],
  园艺: ['园林用品'],
  园林: ['园林用品'],
  户外: ['体育及旅游休闲用品', '园林用品'],
  体育: ['体育及旅游休闲用品'],
  运动: ['体育及旅游休闲用品', '运动服及休闲服'],
  个护: ['个人护理用具'],
  美容: ['个人护理用具'],
  宠物: ['宠物用品'],
  文具: ['办公文具'],
  办公: ['办公文具'],
  母婴: ['孕婴童用品'],
  孕婴童: ['孕婴童用品'],
  医疗: ['医药保健品及医疗器械'],
  保健品: ['医药保健品及医疗器械'],
  服装: ['男女装', '童装', '内衣', '运动服及休闲服'],
  服饰: ['服装饰物及配件', '男女装'],
  鞋服: ['鞋', '男女装'],
  鞋履: ['鞋'],
  工业自动化: ['工业自动化及智能制造'],
  自动化: ['工业自动化及智能制造'],
  农机: ['农业机械（室内/室外）'],
  工程机械: ['工程机械（室内/室外）'],
  通用机械: ['通用机械及机械基础件'],
  加工机械: ['加工机械设备'],
  化工: ['新材料及化工产品'],
  新材料: ['新材料及化工产品'],
};

/** 头部零售商中英文等价组（确保搜中文或英文都能找全公司本尊与渠道品类） */
const RETAILER_SYNONYM_GROUPS: string[][] = [
  ['walmart', 'wal-mart', '沃尔玛'],
  ['costco', '开市客', '好市多'],
  ['ikea', '宜家'],
  ['carrefour', '家乐福'],
  ['home depot', 'homedepot', '家得宝'],
  ['target', '塔吉特'],
  ['aldi', '奥乐齐'],
  ['lidl', '利多'],
  ['tesco', '乐购'],
  ['amazon', '亚马逊'],
  ['lowe', "lowe's", 'lowes', '劳氏'],
  ["sam's club", 'sams club', '山姆'],
  ['best buy', 'bestbuy', '百思买'],
  ['dollar tree', 'dollartree'],
  ['dollar general', 'dollargeneral'],
  ['leroy merlin', '安达屋'],
  ['auchan', '欧尚'],
  ['decathlon', '迪卡侬'],
];

/** 高频品类词中英文等价组 */
const PRODUCT_SYNONYM_GROUPS: string[][] = [
  ['台灯', 'table lamp', 'desk lamp'],
  ['落地灯', 'floor lamp'],
  ['吸顶灯', 'ceiling light', 'ceiling lamp'],
  ['壁灯', 'wall lamp', 'wall light'],
  ['投光灯', 'floodlight', 'flood light'],
  ['工作灯', 'work light', 'work lamp'],
  ['灯带', 'strip light', 'led strip'],
  ['吊灯', 'pendant light', 'chandelier'],
  ['筒灯', 'downlight'],
  ['面板灯', 'panel light'],
  ['高顶灯', 'high bay'],
  ['三防灯', 'tri-proof'],
  ['夜灯', '小夜灯', 'night light'],
  ['蜡烛灯', 'led蜡烛'],
  ['橱柜灯', 'cabinet lighting', 'cabinet light'],
  ['空气炸锅', 'air fryer'],
  ['咖啡机', 'coffee maker', 'coffee machine'],
  ['保温杯', 'insulated bottle', 'thermos'],
  ['收纳箱', 'storage box', 'storage bin'],
  ['取暖器', 'space heater', 'heater'],
  ['拖线板', '排插', 'power strip'],
  ['发光镜', '美妆镜', '浴室镜', 'led mirror'],
  ['露营', 'camping'],
  ['风扇', '电风扇', 'fan'],
  ['吸尘器', 'vacuum cleaner'],
];

/** 中文高频粘连反误伤规则：检索词 -> 需要从目标文本中预先剔除的无关干扰词 */
const CHINESE_NEGATIVE_PHRASES: Record<string, string[]> = {
  台灯: ['舞台灯光', '舞台灯', '控制台灯', '操作台灯'],
  壁灯: ['隔壁灯'],
  灯带: ['台灯带', '挂灯带'],
  拖把: ['摩托把'],
  花盆: ['天花盆'],
};

/** 英文多词短语（按长度降序优先合并，防止被空格拆散） */
const MULTI_WORD_PHRASES: string[] = Array.from(
  new Set(
    [
      ...RETAILER_SYNONYM_GROUPS.flat(),
      ...PRODUCT_SYNONYM_GROUPS.flat(),
      'john lewis',
      'next home',
      'dunnes stores',
      'home bargains',
      'fix price',
      'canadian tire',
      'kave home',
      'casa viva',
      'muy mucho',
    ].filter((p) => p.includes(' '))
  )
).sort((a, b) => b.length - a.length);

/** 从 CATEGORY_KEYWORDS_MAP 提取所有细分产品词（去掉括号说明，保留中英文关键词） */
const KNOWN_PRODUCT_TERMS: Set<string> = (() => {
  const set = new Set<string>();
  for (const keywords of Object.values(CATEGORY_KEYWORDS_MAP)) {
    for (const kw of keywords) {
      const cleaned = kw.replace(/（[^）]*）/g, '').replace(/\([^)]*\)/g, '').trim();
      if (cleaned) set.add(cleaned.toLowerCase());
      for (const part of cleaned.split('/')) {
        const p = part.trim().toLowerCase();
        if (p.length >= 2) set.add(p);
      }
    }
  }
  for (const group of PRODUCT_SYNONYM_GROUPS) {
    for (const term of group) {
      set.add(term.toLowerCase());
    }
  }
  const extraCommonProducts = [
    '吧台灯', '庭院灯', '射灯', '路灯', '轨道灯', '导轨灯', '线条灯', '支架灯', '球泡灯', '感应灯', '灯串', '彩灯', '吊扇灯', '落地台灯', '学习台灯', '护眼灯', '应急灯',
    '空气炸锅', '咖啡机', '榨汁机', '烤面包机', '加湿器', '除湿机', '取暖器', '扫地机', '吹风机', '净水器', '制冰机', '破壁机', '煎烤盘', '洗碗机', '烘干机', '车载冰箱',
    '保温杯', '马克杯', '保鲜盒', '不粘锅', '炒锅', '汤锅', '刀叉', '餐具', '水杯', '玻璃杯', '茶具', '冰格',
    '收纳', '收纳箱', '收纳篮', '收纳筐', '整理箱', '置物架', '衣架', '花盆', '花瓶', '相框', '画框', '香薰', '蜡烛', '挂画', '镜子', '地垫', '抱枕', '盖毯',
    '沙发', '床垫', '餐桌', '办公椅', '书桌', '衣柜', '茶几', '露营椅', '帐篷', '睡袋', '烧烤架', '望远镜', '瑜伽垫', '哑铃', '滑板车', '头盔', '背包', '行李箱', '笔袋', '手账', '笔记本', '贺卡', '泳帽', '泳镜', '游泳',
    '电钻', '扳手', '螺丝', '铰链', '门锁', '挂锁', '水龙头', '花洒', '马桶', '浴缸', '排插', '拖线板', '插座', '开关', '充电宝', '充电器', '数据线', '耳机', '音箱', '无人机', '摄像头',
    '猫粮', '狗粮', '猫砂', '牵引绳', '猫爬架', '宠物窝', '喂食机', '毛绒玩具', '积木', '拼图', '遥控车',
    '圣诞', '万圣节', 'led',
  ];
  for (const term of extraCommonProducts) {
    set.add(term.toLowerCase());
  }
  return set;
})();

const COMPANY_SUFFIX_RE = /(公司|集团|控股|有限|股份|超市|商超|零售|百货|连锁|商店|商城|门店|贸易|进出口|分销|批发|品牌|工厂|制造|科技|实业|电商|渠道)$/;
const PRODUCT_CN_SUFFIX_RE = /^[\u4e00-\u9fa5a-z0-9]{2,8}(灯|灯具|锅|杯|壶|碗|盘|碟|瓶|箱|筐|篮|架|柜|桌|椅|床|垫|毯|枕|巾|伞|鞋|靴|帽|袜|袋|包|镜|锁|刷|剪|钳|锯|钻|锤|尺|泵|阀|扇|炉|机|器|仪|表|车|具|笔|本|纸|盒|套|板|管|线|带|绳|球|拍|笼|窝)$/;

const STANDARD_COUNTRY_SET = new Set(ADMIN_STANDARD_COUNTRIES.map((c) => c.name));
const STANDARD_CATEGORY_LOWER_MAP = new Map(STANDARD_CATEGORIES.map((c) => [c.toLowerCase(), c]));

export function decodeHtmlEntities(text: string): string {
  if (!text) return '';
  return text
    .replace(/&amp;/gi, '&')
    .replace(/&#x27;|&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

export function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function normalizeCompact(text: string): string {
  return decodeHtmlEntities(text || '')
    .toLowerCase()
    .replace(/[\s\-_.'’&/()（）]+/g, '');
}

/**
 * 为检索词构造大小写不敏感正则：
 * - 含 ASCII 字母/数字边界的词（如 target / walmart / led / home depot）施加 ASCII 词边界，
 *   防止 target 误伤 Targetti / Targets / Geometriktarget，同时允许 LED灯带 / Lowe's 命中。
 * - 同时兼容标题中可能未解码的 &amp; / &#x27;。
 */
export function buildTermBoundaryPattern(term: string): string {
  const cleaned = term.trim().toLowerCase();
  if (!cleaned) return '';

  const htmlTolerant = escapeRegex(cleaned)
    .replace(/&/g, '(?:&|&amp;)')
    .replace(/'/g, "(?:'|&#x27;|&#39;)");

  const startsAscii = /^[a-z0-9]/.test(cleaned);
  const endsAscii = /[a-z0-9]$/.test(cleaned);

  const prefix = startsAscii ? '(^|[^a-z0-9])' : '';
  const suffix = endsAscii ? '([^a-z0-9]|$)' : '';
  return `${prefix}${htmlTolerant}${suffix}`;
}

function findSynonymGroup(groups: string[][], lowerTerm: string, compactTerm: string): string[] | null {
  for (const group of groups) {
    if (group.some((item) => item.toLowerCase() === lowerTerm || normalizeCompact(item) === compactTerm)) {
      return group;
    }
  }
  return null;
}

function resolveRegionTokens(rawLower: string): string[] | null {
  const direct = EXTRA_REGION_EXPANSIONS[rawLower];
  if (direct) {
    const expanded = new Set<string>(direct);
    for (const c of ADMIN_STANDARD_COUNTRIES) {
      if (direct.includes(normalizeRegionName(c.region)) || direct.includes(c.region)) {
        expanded.add(c.name);
      }
    }
    return Array.from(expanded);
  }
  if (STANDARD_COUNTRY_SET.has(rawLower)) {
    return [rawLower];
  }
  // 检查大区标准名（亚洲/欧洲/北美洲/南美洲/大洋洲/非洲）
  const norm = normalizeRegionName(rawLower);
  const matchedCountries = ADMIN_STANDARD_COUNTRIES.filter((c) => normalizeRegionName(c.region) === norm);
  if (matchedCountries.length > 0) {
    return Array.from(new Set([rawLower, norm, ...matchedCountries.map((c) => c.name)]));
  }
  return null;
}

function resolveMatchedIndustries(rawLower: string): string[] | null {
  const exactStd = STANDARD_CATEGORY_LOWER_MAP.get(rawLower);
  if (exactStd) return [exactStd];

  const aliased = INDUSTRY_ALIASES[rawLower];
  if (aliased && aliased.length > 0) return [...aliased];

  return null;
}

function isProductTerm(rawLower: string, compactTerm: string): boolean {
  if (COMPANY_SUFFIX_RE.test(rawLower)) return false;
  if (KNOWN_PRODUCT_TERMS.has(rawLower)) return true;
  if (findSynonymGroup(PRODUCT_SYNONYM_GROUPS, rawLower, compactTerm)) return true;
  if (PRODUCT_CN_SUFFIX_RE.test(rawLower)) return true;
  return false;
}

/**
 * 将原始查询按多词短语优先规则拆分为 token 列表（最多 MAX_TOKENS 个）
 */
function tokenizeWithPhrases(normalizedQuery: string): string[] {
  let working = normalizedQuery;
  const placeholders: Array<{ key: string; value: string }> = [];

  for (let i = 0; i < MULTI_WORD_PHRASES.length; i++) {
    const phrase = MULTI_WORD_PHRASES[i];
    const re = new RegExp(`(^|[^a-z0-9])${escapeRegex(phrase)}([^a-z0-9]|$)`, 'gi');
    if (re.test(working)) {
      const key = `__p${i}__`;
      working = working.replace(
        new RegExp(`(^|[^a-z0-9])${escapeRegex(phrase)}([^a-z0-9]|$)`, 'gi'),
        (_m, p1, p2) => `${p1} ${key} ${p2}`
      );
      placeholders.push({ key, value: phrase });
    }
  }

  const rawParts = working
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const tokens: string[] = [];
  for (const part of rawParts) {
    const found = placeholders.find((p) => p.key === part);
    const value = found ? found.value : part;
    if (!tokens.includes(value)) {
      tokens.push(value);
    }
    if (tokens.length >= MAX_TOKENS) break;
  }
  return tokens;
}

export function parseSearchIntent(rawQuery: string, selectedCategory: string = 'All'): ParsedSearchIntent {
  const trimmed = decodeHtmlEntities(String(rawQuery || ''))
    .trim()
    .slice(0, MAX_QUERY_LENGTH)
    .replace(/\s+/g, ' ');

  if (!trimmed) {
    return {
      rawQuery: '',
      normalizedQuery: '',
      compactFullQuery: '',
      fullCompactVariants: [],
      fullTextVariants: [],
      tokens: [],
      hasProductOrIndustryIntent: false,
      hasGeneralIntent: false,
      autoCategoryLock: null,
    };
  }

  const rawTokens = tokenizeWithPhrases(trimmed);
  const tokens: ParsedSearchToken[] = rawTokens.map((raw) => {
    const lower = raw.toLowerCase();
    const compact = normalizeCompact(raw);

    const retailerGroup = findSynonymGroup(RETAILER_SYNONYM_GROUPS, lower, compact);
    const productGroup = findSynonymGroup(PRODUCT_SYNONYM_GROUPS, lower, compact);
    const regionTokens = retailerGroup ? null : resolveRegionTokens(lower);
    const matchedIndustries = retailerGroup || regionTokens ? null : resolveMatchedIndustries(lower);

    let kind: SearchTokenKind;
    if (retailerGroup) {
      kind = 'general';
    } else if (regionTokens) {
      kind = 'region';
    } else if (matchedIndustries) {
      kind = 'industry';
    } else if (isProductTerm(lower, compact)) {
      kind = 'product';
    } else {
      kind = 'general';
    }

    const variantSet = new Set<string>([lower]);
    if (retailerGroup) {
      for (const v of retailerGroup) variantSet.add(v.toLowerCase());
    }
    if (productGroup) {
      for (const v of productGroup) variantSet.add(v.toLowerCase());
    }
    if (regionTokens) {
      // 单一国家英文名（如 germany/usa）额外把标准中文国名加入标题等价词
      if (regionTokens.length === 1) {
        variantSet.add(regionTokens[0].toLowerCase());
      }
    }

    const variants = Array.from(variantSet);
    const compactVariants = Array.from(new Set(variants.map(normalizeCompact).filter(Boolean)));
    const regexPatterns = variants.map(buildTermBoundaryPattern).filter(Boolean);

    const negativeSet = new Set<string>();
    for (const v of variants) {
      for (const neg of CHINESE_NEGATIVE_PHRASES[v] || []) {
        negativeSet.add(neg);
      }
    }

    return {
      raw,
      lower,
      compact,
      kind,
      variants,
      compactVariants,
      regexPatterns,
      negativePhrases: Array.from(negativeSet),
      regionTokens: regionTokens || [],
      matchedIndustries: matchedIndustries || [],
    };
  });

  const compactFullQuery = normalizeCompact(trimmed);
  const fullGroup = findSynonymGroup(RETAILER_SYNONYM_GROUPS, trimmed.toLowerCase(), compactFullQuery);
  const fullTextVariants = Array.from(
    new Set([trimmed.toLowerCase(), ...(fullGroup ? fullGroup.map((v) => v.toLowerCase()) : [])])
  );
  const fullCompactVariants = Array.from(new Set(fullTextVariants.map(normalizeCompact).filter(Boolean)));

  const hasProductOrIndustryIntent = tokens.some((t) => t.kind === 'product' || t.kind === 'industry');
  const hasGeneralIntent = tokens.some((t) => t.kind === 'general');
  const isExplicitCategory = Boolean(selectedCategory && selectedCategory !== 'All');

  // 核心业务规则：用户搜产品/行业词且没有公司词、且未手动切到「客户洞察」时，只返回品类分析
  const autoCategoryLock: 'product' | null =
    !isExplicitCategory && hasProductOrIndustryIntent && !hasGeneralIntent ? 'product' : null;

  return {
    rawQuery: rawQuery || '',
    normalizedQuery: trimmed,
    compactFullQuery,
    fullCompactVariants,
    fullTextVariants,
    tokens,
    hasProductOrIndustryIntent,
    hasGeneralIntent,
    autoCategoryLock,
  };
}

function cleanTextWithNegatives(text: string, negatives: string[]): string {
  let out = decodeHtmlEntities(text || '');
  for (const neg of negatives) {
    if (neg) out = out.split(neg).join(' ');
  }
  return out;
}

function matchesAnyPattern(text: string, patterns: string[], negatives: string[] = []): boolean {
  if (!text || patterns.length === 0) return false;
  const cleaned = cleanTextWithNegatives(text, negatives);
  return patterns.some((pat) => new RegExp(pat, 'i').test(cleaned));
}

function extractCompanyNamePrefix(title: string): string {
  const decoded = decodeHtmlEntities(title || '').trim();
  const stripped = decoded
    .replace(/\s*[-—|｜]\s*360°.*$/i, '')
    .replace(/\s*360°.*$/i, '')
    .replace(/\s*企业战略情报.*$/i, '')
    .replace(/\s*企业洞察报告.*$/i, '')
    .trim();
  return stripped || decoded;
}

/**
 * 本地精准匹配与相关性打分（返回 0 表示不匹配；> 0 分值越高排越前）。
 * 与服务端 SQL 打分规则保持严格一致，同时用于 /my-graph 本地模式及真实数据回归测试。
 */
export function scoreLocalReportMatch(
  report: LocalSearchableReport,
  intent: ParsedSearchIntent
): number {
  if (intent.tokens.length === 0) return 1;

  if (intent.autoCategoryLock && report.category !== intent.autoCategoryLock) {
    return 0;
  }

  const decodedTitle = decodeHtmlEntities(report.title || '');
  const companyTitlePart = extractCompanyNamePrefix(decodedTitle);
  const titleCompact = normalizeCompact(companyTitlePart);

  const primaryName = report.primaryEntityName || (report.category === 'customer' ? companyTitlePart : '');
  const primaryCompact = normalizeCompact(primaryName);
  const aliasNames = report.primaryAliases || [];
  const aliasCompacts = aliasNames.map(normalizeCompact).filter(Boolean);

  const regionSegments = (report.market_region || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const industrySegments = (report.industries || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  let matchedAllThemeInTitle = true;
  let matchedByIndustryOnly = false;

  for (const token of intent.tokens) {
    if (token.kind === 'region') {
      const hitRegion =
        regionSegments.some((seg) => token.regionTokens.includes(seg)) ||
        matchesAnyPattern(decodedTitle, token.regexPatterns);
      if (!hitRegion) return 0;
      continue;
    }

    if (token.kind === 'industry') {
      const hitTitle = matchesAnyPattern(decodedTitle, token.regexPatterns, token.negativePhrases);
      const hitIndustry =
        report.category === 'product' &&
        token.matchedIndustries.some((ind) => industrySegments.includes(ind));
      if (!hitTitle && !hitIndustry) return 0;
      if (!hitTitle && hitIndustry) {
        matchedAllThemeInTitle = false;
        matchedByIndustryOnly = true;
      }
      continue;
    }

    if (token.kind === 'product') {
      const hitTitle = matchesAnyPattern(decodedTitle, token.regexPatterns, token.negativePhrases);
      if (!hitTitle) return 0;
      continue;
    }

    // general (公司/品牌词)：仅查标题、主实体、主实体别称（绝不查摘要）
    const hitTitle = matchesAnyPattern(decodedTitle, token.regexPatterns, token.negativePhrases);
    const hitPrimary =
      report.category === 'customer' &&
      (matchesAnyPattern(primaryName, token.regexPatterns) ||
        token.compactVariants.some((cv) => cv.length >= 2 && primaryCompact === cv) ||
        aliasNames.some((a) => matchesAnyPattern(a, token.regexPatterns)) ||
        aliasCompacts.some((ac) => token.compactVariants.some((cv) => cv.length >= 2 && ac === cv)));

    if (!hitTitle && !hitPrimary) return 0;
    if (!hitTitle) matchedAllThemeInTitle = false;
  }

  // 分层相关性打分
  if (report.category === 'customer') {
    const exactPrimary =
      intent.fullCompactVariants.includes(primaryCompact) ||
      intent.fullCompactVariants.includes(titleCompact) ||
      aliasCompacts.some((ac) => intent.fullCompactVariants.includes(ac));
    if (exactPrimary) return 100;

    const startsWithWord = (text: string, variant: string): boolean => {
      const lower = text.toLowerCase();
      if (!lower.startsWith(variant)) return false;
      const nextChar = lower.slice(variant.length, variant.length + 1);
      if (/[a-z0-9]$/.test(variant) && nextChar && /[a-z0-9]/.test(nextChar)) {
        return false;
      }
      return true;
    };

    const prefixPrimary = intent.fullTextVariants.some(
      (tv) => startsWithWord(companyTitlePart, tv) || startsWithWord(primaryName, tv)
    );
    if (prefixPrimary) return 85;

    return 65;
  }

  // category === 'product'
  if (matchedByIndustryOnly) return 30;
  if (intent.hasGeneralIntent) return 60; // 搜公司名时，渠道品类报告排在公司报告(100/85/65)后面一起显示
  if (matchedAllThemeInTitle) return 75;
  return 60;
}
