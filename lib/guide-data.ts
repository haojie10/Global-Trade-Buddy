import { CREDIT_RULES } from './credit-rules';

export type GuideOrient = 'h' | 'v';

export const GUIDE_COS_DOMAIN = (
  process.env.NEXT_PUBLIC_COS_DOMAIN ||
  'https://marketgraphic-image-1302276463.cos.ap-shanghai.myqcloud.com'
).replace(/\/$/, '');

export const GUIDE_ASSET_BASE = `${GUIDE_COS_DOMAIN}/guide-assets`;

export function getGuideVideoUrl(lessonId: string, orient: GuideOrient): string {
  return `${GUIDE_ASSET_BASE}/videos/${orient}/${lessonId}.mp4`;
}

export function getGuidePosterUrl(lessonId: string, orient: GuideOrient): string {
  return `${GUIDE_ASSET_BASE}/posters/${orient}/${lessonId}.jpg`;
}

export function getGuideImageUrl(filename: string): string {
  return `${GUIDE_ASSET_BASE}/images/${filename}`;
}

export interface GuideCta {
  label: string;
  href?: string;
  action?: 'auth' | 'custom_report' | 'feedback';
}

export interface GuideLesson {
  id: string;
  no: number;
  title: string;
  subtitle: string;
  durationH: string;
  durationV: string;
  durationIsoH: string;
  summary: string;
  screenshot?: { file: string; alt: string };
  bullets: { lead: string; text: string }[];
  tip?: string;
  cta: GuideCta;
}

export interface GuideWorkflow {
  id: string;
  badge: string;
  title: string;
  time: string;
  audience: string;
  steps: { label: string; lessonId: string }[];
  cta: GuideCta;
}

export interface GuideChecklistItem {
  id: string;
  title: string;
  desc: string;
  href?: string;
  action?: 'auth';
  badge?: string;
}

export interface GuideFaq {
  q: string;
  a: string;
}

export const GUIDE_FULL_COURSE = {
  id: '00-full-course',
  title: '全站使用教程完整合集（第 1–10 课连播）',
  subtitle: '11 分钟系统掌握外贸智友全部核心模块',
  durationH: '11:20',
  durationV: '11:13',
  durationIsoH: 'PT11M20S',
};

export const GUIDE_WORKFLOWS: GuideWorkflow[] = [
  {
    id: 'wf-client',
    badge: '场景 A · 展前 / 开发信前',
    title: '10 分钟摸透一个海外大客户',
    time: '约 10 分钟',
    audience: '外贸业务员 · 大客户开发',
    steps: [
      { label: '报告大厅搜客户名', lessonId: '03-reports' },
      { label: '免费读 360° 采购与供应链洞察', lessonId: '04-report-detail' },
      { label: `花 ${CREDIT_RULES.CONTACT_UNLOCK_COST} Credits 解锁全部采购联系人`, lessonId: '05-contacts' },
      { label: '加入个人图谱并记录跟进笔记', lessonId: '06-graph' },
    ],
    cta: { label: '去报告大厅搜客户 →', href: '/reports' },
  },
  {
    id: 'wf-category',
    badge: '场景 B · 工厂选品 / 切入新渠道',
    title: '从零拆解目标国渠道与价格带',
    time: '约 15 分钟',
    audience: '外贸工厂 · 品牌出海负责人',
    steps: [
      { label: '行业百科查流通图谱与价格瀑布', lessonId: '08-wiki' },
      { label: '报告大厅筛选对应市场品类分析', lessonId: '03-reports' },
      { label: '看用户痛点与产品升级建议', lessonId: '04-report-detail' },
      { label: '没收录的目标渠道直接提交定制', lessonId: '09-custom-feedback' },
    ],
    cta: { label: '免费查阅行业百科 →', href: '/wiki' },
  },
  {
    id: 'wf-credits',
    badge: '场景 C · 零成本高频使用',
    title: '让你的 Credits 点数越用越多',
    time: '约 3 分钟',
    audience: '外贸 SOHO · 团队协作',
    steps: [
      { label: `注册立领 ${CREDIT_RULES.SIGNUP_BONUS} Credits（在线阅读全免费）`, lessonId: '02-account' },
      { label: `复制邀请链接发同行（双方各 +${CREDIT_RULES.INVITE_BONUS}）`, lessonId: '10-credits' },
      { label: `补充名片上的企业采购邮箱（+${CREDIT_RULES.CONTACT_CONTRIBUTION_REWARD}/条，无限累计）`, lessonId: '05-contacts' },
    ],
    cta: { label: '查看点数规则与邀请方式 →', href: '#lesson-10-credits' },
  },
];

export const GUIDE_CHECKLIST: GuideChecklistItem[] = [
  {
    id: 'chk-signup',
    title: `注册账号并领取 ${CREDIT_RULES.SIGNUP_BONUS} Credits 新手礼包`,
    desc: '邮箱验证码注册，全站深度研报登录后均可免费在线阅读。',
    action: 'auth',
    badge: `+${CREDIT_RULES.SIGNUP_BONUS} Credits`,
  },
  {
    id: 'chk-read',
    title: '免费阅读第 1 篇客户洞察报告，并点击「加入图谱」',
    desc: '在报告大厅搜索你正在跟进的海外客户，点击标题右侧「加入图谱」收藏。',
    href: '/reports',
    badge: '免费',
  },
  {
    id: 'chk-graph',
    title: '打开「个人图谱」，点击节点查看你的商业关系网',
    desc: '看看客户与竞争对手、品类、渠道之间是如何自动连线的。',
    href: '/my-graph',
    badge: '第二大脑',
  },
  {
    id: 'chk-news',
    title: '在「每日资讯」勾选订阅你主营的 1–3 个行业',
    desc: '系统自动记住行业偏好，下次打开直接看与你相关的海外动态。',
    href: '/news',
    badge: '54 行业',
  },
  {
    id: 'chk-invite',
    title: '到首页底部复制你的专属邀请链接，分享给同事或同行',
    desc: `好友通过链接注册成功后，双方各得 +${CREDIT_RULES.INVITE_BONUS} Credits，永久有效。`,
    href: '/#membership-section',
    badge: `双方各 +${CREDIT_RULES.INVITE_BONUS}`,
  },
];

export const GUIDE_LESSONS: GuideLesson[] = [
  {
    id: '01-overview',
    no: 1,
    title: '平台总览',
    subtitle: '3 分钟认识外贸智友的六大模块与核心价值',
    durationH: '01:34',
    durationV: '01:36',
    durationIsoH: 'PT1M34S',
    summary:
      '外贸智友（Market Graphic）用 360° 视角帮你穿透海外客户在市场中的位置：上游是谁、下游是谁、竞争者是谁、走哪些渠道。顶栏 6 项即全部功能入口。',
    screenshot: { file: 'home_hero.jpg', alt: '外贸智友首页全景视图' },
    bullets: [
      { lead: '免登录开放模块', text: '「每日资讯」「行业百科」与「报告大厅」列表均可直接浏览，行业百科全文永久免费免登录。' },
      { lead: '三大核心能力', text: '每周行业资讯 + 客户 360° 洞察（单企业战略情报）+ 品类 360° 洞察（渠道×品类价格带与研发建议）。' },
      { lead: '统一 Credits 体系', text: `注册即送 ${CREDIT_RULES.SIGNUP_BONUS} 点；登录后在线阅读全站报告完全免费，仅离线 HTML 下载与解锁采购联系人消耗少量点数。` },
    ],
    tip: '手机端点击右上角 ☰ 菜单，可访问与电脑端一致的全部模块并在底部查看当前剩余点数。',
    cta: { label: '去报告大厅逛逛 →', href: '/reports' },
  },
  {
    id: '02-account',
    no: 2,
    title: '注册与登录',
    subtitle: `邮箱验证码 30 秒完成注册，立送 ${CREDIT_RULES.SIGNUP_BONUS} Credits`,
    durationH: '01:08',
    durationV: '01:09',
    durationIsoH: 'PT1M8S',
    summary:
      '点击右上角「登录 / 注册」或首页「免费开始」即可注册，支持邮箱验证码找回密码，以及随时在个人菜单修改密码。',
    screenshot: { file: 'auth_register.jpg', alt: '新用户注册窗口' },
    bullets: [
      { lead: '注册必填项', text: '昵称（限 5 个汉字 / 10 字节，仅中英文数字）、常用邮箱、邮箱验证码、密码（≥ 8 位且含字母与数字）。' },
      { lead: '邀请注册加赠', text: `通过好友专属邀请链接打开网站并完成注册，双方各自额外获得 +${CREDIT_RULES.INVITE_BONUS} Credits。` },
      { lead: '找回与修改密码', text: '登录窗口点击「忘记密码？」可用邮箱验证码重置；登录后悬停右上角昵称可「修改密码」或「退出登录」。' },
    ],
    cta: { label: '立即免费注册 / 登录 →', action: 'auth' },
  },
  {
    id: '03-reports',
    no: 3,
    title: '报告大厅',
    subtitle: '关键词搜索 + 三维组合筛选，秒级定位目标客户与品类研报',
    durationH: '01:00',
    durationV: '01:00',
    durationIsoH: 'PT1M0S',
    summary:
      '汇集平台全部「客户洞察」与「品类分析」深度研报，支持公司名、渠道、品类关键词即时搜索与多维筛选，向下滚动自动加载更多。',
    screenshot: { file: 'reports.jpg', alt: '报告大厅筛选与卡片列表' },
    bullets: [
      { lead: '两类报告区分', text: '橙色「客户洞察」为单个海外企业 360° 战略情报；「品类分析」为某渠道×某品类的货架与供应链调研。' },
      { lead: '三维组合筛选', text: '支持按「报告类别」「市场区域」「相关行业（54 标准品类）」与搜索词自由叠加过滤。' },
      { lead: '快捷收藏入图谱', text: '点击卡片右上角 ☆ 星标即可加入/移出收藏，已收藏报告将自动呈现在「个人图谱」中。' },
    ],
    cta: { label: '进入报告大厅 →', href: '/reports' },
  },
  {
    id: '04-report-detail',
    no: 4,
    title: '阅读报告详情',
    subtitle: '登录免费在线读全文 · 全屏沉浸 · 备忘笔记 · 离线 HTML 下载',
    durationH: '01:27',
    durationV: '01:16',
    durationIsoH: 'PT1M27S',
    summary:
      '未登录仅看摘要与章节大纲；登录后全站所有研报均可免费在线阅读全文，还支持全屏阅读、私有笔记沉淀与完整独立 HTML 导出。',
    screenshot: { file: 'report_top.jpg', alt: '报告详情页顶部操作栏与摘要' },
    bullets: [
      { lead: '全屏沉浸与大图预览', text: '点击正文右下角全屏图标进入沉浸阅读（Esc 退出）；正文内任意图表与概念图均可点击放大。' },
      { lead: '离线 HTML 下载', text: `点击「下载离线HTML」导出可独立打开的完整报告。首次消耗 ${CREDIT_RULES.REPORT_DOWNLOAD_COST} Credits，同账号重复下载同一报告永久免费。` },
      { lead: '私有业务备忘笔记', text: '正文下方可记录跟进要点、交期与报价构想，仅本人可见，并同步显示在个人图谱节点面板中。' },
      { lead: '延伸知识链条', text: '文末自动推荐强关联客户与品类报告，助你顺藤摸瓜发现同赛道潜在大买家。' },
    ],
    tip: '为保护商业情报版权，已解锁报告页面带有包含您账号信息的动态防盗水印，请勿公开截图外传。',
    cta: { label: '挑选一篇报告体验阅读 →', href: '/reports' },
  },
  {
    id: '05-contacts',
    no: 5,
    title: '采购联系人',
    subtitle: `一次消耗 ${CREDIT_RULES.CONTACT_UNLOCK_COST} Credits 解锁全部决策人 · 补充企业联系人无限赚点数`,
    durationH: '01:10',
    durationV: '01:10',
    durationIsoH: 'PT1M10S',
    summary:
      '在客户洞察报告顶部即可查看已收录的潜在采购决策人数量，按企业打包解锁并永久免费复看；同时欢迎众包补充真实企业联系人赚取 Credits。',
    screenshot: { file: 'contacts_locked.jpg', alt: '采购联系人打包解锁弹窗' },
    bullets: [
      { lead: '按企业打包解锁', text: `未解锁前严格脱敏，不返回邮箱/电话明文。一次性消耗 ${CREDIT_RULES.CONTACT_UNLOCK_COST} Credits 解锁该企业名下全部联系人，之后永久免费复看。` },
      { lead: '搜索、复制与活性校验', text: '支持按姓名/职位/邮箱/微信号检索、一键复制联系方式，并展示邮箱活性验证状态（✓ 有效邮箱 / ⚠ 有风险 / 未验证）。' },
      { lead: 'UGC 补充赚点数', text: `点击「+ 补充联系人」提交姓名与企业官方邮箱（自动拦截 Gmail/QQ/163 等公共邮箱），审核通过即奖 +${CREDIT_RULES.CONTACT_CONTRIBUTION_REWARD} Credits，无限累计。` },
    ],
    cta: { label: '去报告大厅查看客户联系人 →', href: '/reports' },
  },
  {
    id: '06-graph',
    no: 6,
    title: '个人图谱',
    subtitle: '将收藏的报告编织成你的专属外贸星空知识网络',
    durationH: '01:07',
    durationV: '01:11',
    durationIsoH: 'PT1M7S',
    summary:
      '你收藏的所有客户洞察与品类分析报告会自动连成可拖拽缩放的拓扑网络，直观揭示竞争、供销、经营与涉及关系（推荐电脑端体验）。',
    screenshot: { file: 'graph.jpg', alt: '个人图谱与右侧整体情况看板' },
    bullets: [
      { lead: '节点与四种连线', text: '橙色节点为客户洞察、灰色节点为品类分析；连线区分竞争关系、供销关系、经营关系与涉及关系，图例支持点击显隐。' },
      { lead: '筛选与一阶聚焦', text: '顶部可按区域市场、国家、产品品类组合筛选；点击任意节点聚焦其一阶关联，右侧直接查看概述、编辑笔记或跳转正文。' },
      { lead: '看板与收藏管理', text: '未选中节点时右侧展示整体情况看板；页面下方「你的报告」列表可取消不常用收藏，保持图谱清爽。' },
    ],
    cta: { label: '打开我的个人图谱 →', href: '/my-graph' },
  },
  {
    id: '07-news',
    no: 7,
    title: '每日资讯',
    subtitle: '追踪 54 个外贸行业实时动态，支持多选订阅偏好记忆',
    durationH: '00:57',
    durationV: '00:57',
    durationIsoH: 'PT57S',
    summary:
      '持续追踪海外大买家采购动向、门店扩张/重组、行业协会标准与关税合规变动，并把每条资讯与站内深度研报打通。',
    screenshot: { file: 'news.jpg', alt: '每日资讯大厅与行业订阅栏' },
    bullets: [
      { lead: '关键词 + 区域检索', text: '可按买家名、零售渠道、品类或关税关键词快速搜索，并按全球主要市场区域过滤。' },
      { lead: '54 行业订阅记忆', text: '展开「行业资讯订阅」勾选你的主营行业（可多选），浏览器会自动记住偏好，下次打开直达目标动态。' },
      { lead: '深度解读与关联研报', text: '详情页提供中文深度提炼、原始报道直链（「查看新闻原文 ↗」）及文末「相关深度出海研报推荐」。' },
    ],
    cta: { label: '查看今日外贸资讯 →', href: '/news' },
  },
  {
    id: '08-wiki',
    no: 8,
    title: '行业百科',
    subtitle: '免登录永久免费，按「国家 × 品类」拆解海外全链路流通图谱',
    durationH: '01:03',
    durationV: '01:03',
    durationIsoH: 'PT1M3S',
    summary:
      '面向所有外贸人免登录公开开放。每个词条都完整拆解本土制造 vs 海外进口格局、FOB 到终端零售的价格瀑布、代表采购买家与准入门槛。',
    screenshot: { file: 'wiki_index.jpg', alt: '行业百科大厅与流通原型筛选' },
    bullets: [
      { lead: '支持 6 位 HS 编码直查', text: '可直接输入国家、品类名称或 6 位 HS 编码（如 940542），也可按大区、54 标准品类与 5 类「流通原型」筛选。' },
      { lead: 'GEO 核心事实速览', text: '首屏直出市场体量、本土/进口占比（附 UN Comtrade 校验）、FOB → 终端零售价差倍率与收录真实渠道玩家数。' },
      { lead: '机器直读 Markdown', text: '每篇词条均提供「复制 Markdown 链接」，方便直接投喂给你的 AI 助手做进一步方案撰写。' },
    ],
    cta: { label: '免费浏览行业百科 →', href: '/wiki' },
  },
  {
    id: '09-custom-feedback',
    no: 9,
    title: '报告定制与问题反馈',
    subtitle: '没找到你要的目标客户或渠道？提交定向定制，完成后邮件通知',
    durationH: '00:59',
    durationV: '00:59',
    durationIsoH: 'PT59S',
    summary:
      '导航栏「报告定制」支持按渠道品类或目标企业发起定向调研；「问题反馈」随时接收你的功能建议、体验优化与数据纠错。',
    screenshot: { file: 'custom_report.jpg', alt: '出海研报定向定制弹窗' },
    bullets: [
      { lead: '渠道品类深度调研', text: '填写目标销售渠道/大卖场（如 Dollarama、Costco）、具体产品名称与目标国家/地区即可下单。' },
      { lead: '海外企业战略洞察', text: '填写目标海外企业名称、官方网址（选填）与主要运营市场，由管理员与 AI 智能体接单调研。' },
      { lead: '完成自动邮件提醒', text: '定制报告上架后系统会向您的注册邮箱发送通知；问题反馈支持 5 大分类，管理员第一时间跟进。' },
    ],
    cta: { label: '立即提交研报定制需求 →', action: 'custom_report' },
  },
  {
    id: '10-credits',
    no: 10,
    title: 'Credits 与邀请好友',
    subtitle: '一套点数全站通用，邀请同行 + 补充联系人持续免费赚点数',
    durationH: '00:55',
    durationV: '00:53',
    durationIsoH: 'PT55S',
    summary:
      '清楚透明的 Credits 计费规则：在线阅读全免费，仅离线下载与解锁联系人消耗少量点数，且所有已解锁权益永久有效不重复扣费。',
    bullets: [
      { lead: '随时查看余额', text: '登录后右上角实时展示 ⚡ Credits 余额（鼠标悬停可看计费规则），手机端在 ☰ 菜单底部展示。' },
      { lead: '邀请好友双方各 +100', text: `回到首页底部「邀请好友与开启之旅」，点击「复制专属链接」发给同行，好友注册成功后双方各获赠 +${CREDIT_RULES.INVITE_BONUS} Credits。` },
      { lead: '贡献联系人无限累计', text: `每补充 1 位经管理员核验通过的企业采购联系人，额外奖励 +${CREDIT_RULES.CONTACT_CONTRIBUTION_REWARD} Credits，不设上限。` },
    ],
    cta: { label: '去首页复制专属邀请链接 →', href: '/#membership-section' },
  },
];

export const GUIDE_TRUST_PILLARS = [
  {
    icon: '🔍',
    title: '多源交叉校验的数据底座',
    desc: '研报与行业百科综合上市公司财报、UN Comtrade 贸易流、海外主流零售渠道在架 SKU 与行业协会标准交叉核验，拒绝空泛堆砌。',
  },
  {
    icon: '🛡️',
    title: '采购邮箱活性探测与严格脱敏',
    desc: '未解锁前后端接口绝不返回邮箱/电话明文；解锁后展示单点邮箱活性验证状态（有效 / 有风险 / 未验证），并拦截公共免费邮箱混入。',
  },
  {
    icon: '🔒',
    title: '私有笔记与个人图谱完全隔离',
    desc: '您在报告页保存的跟进笔记与个人图谱拓扑结构严格绑定个人账号，仅本人可见，数据托管于国内独立服务器，合规安心。',
  },
  {
    icon: '🏷️',
    title: '动态防盗水印保护商业情报',
    desc: '已解锁报告页面加载含账号信息的动态水印，防止深度商业调研被恶意批量搬运外流，维护付费与注册用户的长期竞争优势。',
  },
];

export const GUIDE_FAQS: GuideFaq[] = [
  {
    q: '在线阅读报告要消耗 Credits 吗？',
    a: '不需要。登录账号后，全站所有客户洞察与品类分析报告均可免费在线阅读全文，收藏入图谱和保存备忘笔记也全部免费；只有「下载离线 HTML」和「解锁采购联系人」会消耗 Credits。',
  },
  {
    q: '同一份报告下载两次离线 HTML 会重复扣费吗？',
    a: `不会。系统按账号与报告维度记录，首次下载消耗 ${CREDIT_RULES.REPORT_DOWNLOAD_COST} Credits，同一账号后续重复下载同一份报告永久免费。`,
  },
  {
    q: '解锁采购联系人是按人数收费的吗？',
    a: `不是。只需一次性消耗 ${CREDIT_RULES.CONTACT_UNLOCK_COST} Credits，即可打包解锁该企业名下全部已收录的采购联系人，之后永久免费复看。`,
  },
  {
    q: '为什么我补充的采购联系人没有通过审核？',
    a: '常见原因包括：使用了 Gmail / QQ / 163 / Foxmail 等公共免费邮箱、该邮箱已在平台库中存在（不重复发奖）、或无法通过企业邮箱域名活性核验。',
  },
  {
    q: '打开「个人图谱」为什么是空的？',
    a: '为了让图谱保持清晰，系统只绘制您「已收藏」的报告。前往报告大厅点击卡片右上角星标，或在报告详情页点击「加入图谱 (点击收藏)」，刷新图谱即可看到连线。',
  },
  {
    q: '提交「报告定制」后多久能完成？怎么知道做好了？',
    a: '定制需求提交后会由管理员与 AI 智能体接单处理，报告生成上架后系统会自动发送邮件通知到您的注册邮箱。',
  },
  {
    q: '「每日资讯」里勾选的行业订阅会丢失吗？',
    a: '行业偏好保存在当前浏览器本地存储中，同一设备再次打开会自动生效；如果更换浏览器或清除站点缓存，重新勾选即可。',
  },
  {
    q: '遇到数据错误或使用问题怎么联系你们？',
    a: '点击顶部导航栏「问题反馈」，选择对应分类（功能建议 / 体验优化 / 研报质量 / 数据纠错 / 其他问题）并填写说明，管理员会第一时间收到通知并跟进。',
  },
];

export const GUIDE_CHANGELOG = [
  { date: '2026-12', title: '「使用指南」图文 + 全模块中配视频教程上线', desc: '覆盖 10 大前台模块，自动适配电脑横屏 16:9 与手机竖屏 9:16 观看。' },
  { date: '2026-12', title: '采购联系人邮箱活性分级与多市场扩充', desc: '新增有效/有风险状态标识，自动隐藏无效邮箱，覆盖七大主要海外市场买手。' },
  { date: '2026-11', title: '行业百科（Wiki）免登录公开上线', desc: '推出「国家 × 品类」流通图谱、价格瀑布与机器直读 Markdown，免登录永久免费阅读。' },
  { date: '2026-11', title: '统一 Credits 体系升级', desc: `新用户注册即送 ${CREDIT_RULES.SIGNUP_BONUS} Credits，全站报告登录免费在线读，支持 UGC 补充联系人赚点数。` },
];
