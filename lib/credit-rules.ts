/**
 * 统一 Credit 规则常量与企业邮箱校验工具（纯客户端/服务端共享，零数据库依赖）
 */
export const CREDIT_RULES = {
  SIGNUP_BONUS: 500,
  INVITE_BONUS: 100,
  REPORT_DOWNLOAD_COST: 10,
  CONTACT_UNLOCK_COST: 5,
  CONTACT_CONTRIBUTION_REWARD: 10,
} as const;

export type CreditTxType =
  | 'signup_bonus'
  | 'invite_bonus'
  | 'report_download'
  | 'contact_unlock'
  | 'contact_contribution'
  | 'admin_adjust';

/**
 * 常见个人/免费公共邮箱域名黑名单（强拦截，防止非企业采购邮箱混入 CRM）
 */
export const PUBLIC_EMAIL_DOMAINS = new Set<string>([
  // 国际常见免费邮箱
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.jp',
  'yahoo.co.uk',
  'yahoo.com.cn',
  'yahoo.com.tw',
  'yahoo.fr',
  'yahoo.de',
  'ymail.com',
  'rocketmail.com',
  'hotmail.com',
  'hotmail.co.uk',
  'hotmail.fr',
  'hotmail.de',
  'outlook.com',
  'outlook.cn',
  'live.com',
  'live.cn',
  'msn.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'protonmail.com',
  'proton.me',
  'pm.me',
  'gmx.com',
  'gmx.de',
  'gmx.net',
  'web.de',
  'mail.com',
  'yandex.com',
  'yandex.ru',
  'mail.ru',
  'bk.ru',
  'inbox.ru',
  'list.ru',
  'zoho.com',
  'zohomail.com',
  'fastmail.com',
  'tutanota.com',
  'tuta.io',
  'naver.com',
  'daum.net',
  'hanmail.net',
  'rediffmail.com',
  // 国内常见免费邮箱
  'qq.com',
  'vip.qq.com',
  'foxmail.com',
  '163.com',
  'vip.163.com',
  '126.com',
  'yeah.net',
  '188.com',
  'sina.com',
  'sina.cn',
  'vip.sina.com',
  'sohu.com',
  'aliyun.com',
  '139.com',
  '189.cn',
  'wo.cn',
  '21cn.com',
  'tom.com',
  '163.net',
  '263.net',
  'eyou.com',
  'sogou.com',
  // 常见一次性/临时邮箱
  'mailinator.com',
  'guerrillamail.com',
  'tempmail.com',
  '10minutemail.com',
  'yopmail.com',
  'sharklasers.com',
]);

const BASIC_EMAIL_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/;

export function extractEmailDomain(email: string): string {
  const normalized = (email || '').trim().toLowerCase();
  const atIndex = normalized.lastIndexOf('@');
  if (atIndex === -1 || atIndex === normalized.length - 1) {
    return '';
  }
  return normalized.slice(atIndex + 1);
}

export function isPublicEmailDomain(email: string): boolean {
  const domain = extractEmailDomain(email);
  if (!domain) return false;
  return PUBLIC_EMAIL_DOMAINS.has(domain);
}

export function validateCorporateEmail(email: string): { valid: boolean; reason?: string; normalizedEmail?: string; domain?: string } {
  const normalizedEmail = (email || '').trim().toLowerCase();
  if (!normalizedEmail) {
    return { valid: false, reason: '请填写联系人企业邮箱' };
  }
  if (!BASIC_EMAIL_REGEX.test(normalizedEmail)) {
    return { valid: false, reason: '邮箱格式不正确，请检查后重新输入' };
  }
  const domain = extractEmailDomain(normalizedEmail);
  if (PUBLIC_EMAIL_DOMAINS.has(domain)) {
    return {
      valid: false,
      reason: `暂不支持提交公共免费邮箱（@${domain}），请填写海外买家的企业官方邮箱`,
    };
  }
  return { valid: true, normalizedEmail, domain };
}
