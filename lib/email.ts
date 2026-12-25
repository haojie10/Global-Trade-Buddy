import crypto from 'crypto';
import nodemailer from 'nodemailer';

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  fromEmail: string;
  fromName: string;
}

export interface TencentSesConfig {
  secretId: string;
  secretKey: string;
  region: string;
  fromEmail: string;
  fromName: string;
}

export interface SesTemplatePayload {
  templateId: number;
  templateData: Record<string, string>;
}

export interface SendMailOptions {
  to: string;
  subject: string;
  html: string;
  fromName?: string;
  replyTo?: string;
  sesTemplate?: SesTemplatePayload;
}

export function getSmtpConfig(): SmtpConfig | null {
  const host = process.env.SMTP_HOST?.trim();
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS;

  if (!host || !user || !pass) {
    return null;
  }

  const parsedPort = process.env.SMTP_PORT ? parseInt(process.env.SMTP_PORT, 10) : 465;
  const port = Number.isNaN(parsedPort) ? 465 : parsedPort;
  // 允许 SMTP 登录账号与发件人地址分离（兼容腾讯企业邮、企业 SES SMTP 等）
  const fromEmail = process.env.SMTP_FROM?.trim() || user;
  const fromName = process.env.SMTP_FROM_NAME?.trim() || 'GlobalTradeBuddy 外贸智友';

  return {
    host,
    port,
    secure: port === 465,
    user,
    pass,
    fromEmail,
    fromName,
  };
}

export function getTencentSesConfig(): TencentSesConfig | null {
  const secretId = process.env.TENCENT_SES_SECRET_ID?.trim() || process.env.COS_SECRET_ID?.trim();
  const secretKey = process.env.TENCENT_SES_SECRET_KEY?.trim() || process.env.COS_SECRET_KEY?.trim();
  // 必须显式配置已验证的发信域名地址，避免误用个人 QQ 邮箱作为 SES 发件人
  const fromEmail = process.env.TENCENT_SES_FROM?.trim() || process.env.SMTP_FROM?.trim();

  if (!secretId || !secretKey || !fromEmail) {
    return null;
  }

  const region = process.env.TENCENT_SES_REGION?.trim() || 'ap-guangzhou';
  const fromName =
    process.env.TENCENT_SES_FROM_NAME?.trim() ||
    process.env.SMTP_FROM_NAME?.trim() ||
    'GlobalTradeBuddy 外贸智友';

  return {
    secretId,
    secretKey,
    region,
    fromEmail,
    fromName,
  };
}

export function getSesTemplateId(envKey: string): number | undefined {
  const raw = process.env[envKey]?.trim();
  if (!raw) return undefined;
  const parsed = parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export function isEmailServiceConfigured(): boolean {
  return Boolean(getTencentSesConfig() || getSmtpConfig());
}

async function sendViaTencentSes(
  config: TencentSesConfig,
  options: SendMailOptions
): Promise<boolean> {
  if (!options.sesTemplate?.templateId) {
    return false;
  }

  const host = 'ses.tencentcloudapi.com';
  const service = 'ses';
  const action = 'SendEmail';
  const version = '2020-10-02';
  const displayName = options.fromName?.trim() || config.fromName;

  const requestBody: Record<string, unknown> = {
    FromEmailAddress: `${displayName} <${config.fromEmail}>`,
    Destination: [options.to],
    Subject: options.subject,
    Template: {
      TemplateID: options.sesTemplate.templateId,
      TemplateData: JSON.stringify(options.sesTemplate.templateData || {}),
    },
    TriggerType: 1, // 1 表示触发类/事务类邮件（验证码、系统通知）
  };

  if (options.replyTo) {
    requestBody.ReplyToAddresses = options.replyTo;
  }

  const payload = JSON.stringify(requestBody);
  const timestamp = Math.floor(Date.now() / 1000);
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);

  const sha256Hex = (text: string) => crypto.createHash('sha256').update(text).digest('hex');
  const hmac = (key: string | Buffer, text: string) =>
    crypto.createHmac('sha256', key).update(text).digest();

  const canonicalHeaders = `content-type:application/json; charset=utf-8\nhost:${host}\nx-tc-action:${action.toLowerCase()}\n`;
  const signedHeaders = 'content-type;host;x-tc-action';
  const canonicalRequest = [
    'POST',
    '/',
    '',
    canonicalHeaders,
    signedHeaders,
    sha256Hex(payload),
  ].join('\n');

  const credentialScope = `${date}/${service}/tc3_request`;
  const stringToSign = [
    'TC3-HMAC-SHA256',
    timestamp,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const secretDate = hmac(`TC3${config.secretKey}`, date);
  const secretService = hmac(secretDate, service);
  const secretSigning = hmac(secretService, 'tc3_request');
  const signature = crypto.createHmac('sha256', secretSigning).update(stringToSign).digest('hex');
  const authorization = `TC3-HMAC-SHA256 Credential=${config.secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const response = await fetch(`https://${host}`, {
      method: 'POST',
      headers: {
        Authorization: authorization,
        'Content-Type': 'application/json; charset=utf-8',
        Host: host,
        'X-TC-Action': action,
        'X-TC-Timestamp': String(timestamp),
        'X-TC-Version': version,
        'X-TC-Region': config.region,
      },
      body: payload,
      signal: controller.signal,
    });

    const data: any = await response.json();
    if (!response.ok || data?.Response?.Error) {
      const errCode = data?.Response?.Error?.Code || `HTTP_${response.status}`;
      const errMsg = data?.Response?.Error?.Message || 'Unknown SES error';
      console.error(`[sendMail][TencentSES] 发送失败 (${errCode}): ${errMsg}`);
      return false;
    }

    return true;
  } catch (err: any) {
    console.error('[sendMail][TencentSES] 请求异常:', err?.message || err);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function sendMail(options: SendMailOptions): Promise<boolean> {
  const sesConfig = getTencentSesConfig();
  if (sesConfig && options.sesTemplate?.templateId) {
    const sesSent = await sendViaTencentSes(sesConfig, options);
    if (sesSent) {
      return true;
    }
    if (process.env.TENCENT_SES_FALLBACK_SMTP === 'false') {
      return false;
    }
    console.warn('[sendMail] 腾讯云 SES 发送未成功，尝试平滑回退至 SMTP 通道');
  }

  const config = getSmtpConfig();

  if (!config) {
    console.warn('[sendMail] 未配置可用邮件服务（SES/SMTP），跳过实际邮件发送');
    return false;
  }

  try {
    const transporter = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      auth: { user: config.user, pass: config.pass },
      connectionTimeout: 5000, // 5秒连接超时
      greetingTimeout: 5000,   // 5秒握手超时
      socketTimeout: 8000      // 8秒套接字超时
    });

    const displayName = options.fromName?.trim() || config.fromName;
    const mailOptions: nodemailer.SendMailOptions = {
      from: `"${displayName}" <${config.fromEmail}>`,
      to: options.to,
      subject: options.subject,
      html: options.html,
      ...(options.replyTo ? { replyTo: options.replyTo } : {}),
    };

    await transporter.sendMail(mailOptions);
    return true;
  } catch (err: any) {
    console.error('[sendMail] 邮件发送异常:', err.message || err);
    return false;
  }
}

