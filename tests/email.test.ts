import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const sendMailMock = vi.fn();
const createTransportMock = vi.fn(() => ({
  sendMail: sendMailMock,
}));

vi.mock('nodemailer', () => ({
  default: {
    createTransport: createTransportMock,
  },
}));

describe('lib/email', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    sendMailMock.mockReset();
    vi.restoreAllMocks();
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PORT;
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    delete process.env.SMTP_FROM;
    delete process.env.SMTP_FROM_NAME;
    delete process.env.TENCENT_SES_SECRET_ID;
    delete process.env.TENCENT_SES_SECRET_KEY;
    delete process.env.TENCENT_SES_REGION;
    delete process.env.TENCENT_SES_FROM;
    delete process.env.TENCENT_SES_FROM_NAME;
    delete process.env.TENCENT_SES_FALLBACK_SMTP;
    delete process.env.COS_SECRET_ID;
    delete process.env.COS_SECRET_KEY;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('未配置 SMTP 环境变量时 getSmtpConfig 返回 null 且 sendMail 返回 false', async () => {
    const { getSmtpConfig, sendMail } = await import('../lib/email');
    expect(getSmtpConfig()).toBeNull();
    const ok = await sendMail({
      to: 'user@example.com',
      subject: 'Test',
      html: '<p>hello</p>',
    });
    expect(ok).toBe(false);
    expect(createTransportMock).not.toHaveBeenCalled();
  });

  it('未设置 SMTP_FROM 时默认使用 SMTP_USER 作为发件人邮箱', async () => {
    process.env.SMTP_HOST = 'smtp.exmail.qq.com';
    process.env.SMTP_PORT = '465';
    process.env.SMTP_USER = 'notification@marketgraphic.cn';
    process.env.SMTP_PASS = 'secret-auth-code';
    sendMailMock.mockResolvedValueOnce({ messageId: 'msg-1' });

    const { getSmtpConfig, sendMail } = await import('../lib/email');
    expect(getSmtpConfig()).toMatchObject({
      host: 'smtp.exmail.qq.com',
      port: 465,
      secure: true,
      user: 'notification@marketgraphic.cn',
      fromEmail: 'notification@marketgraphic.cn',
      fromName: 'GlobalTradeBuddy 外贸智友',
    });

    const ok = await sendMail({
      to: 'user@example.com',
      subject: '验证码',
      html: '<p>123456</p>',
    });

    expect(ok).toBe(true);
    expect(createTransportMock).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'smtp.exmail.qq.com',
        port: 465,
        secure: true,
        auth: {
          user: 'notification@marketgraphic.cn',
          pass: 'secret-auth-code',
        },
      })
    );
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        from: '"GlobalTradeBuddy 外贸智友" <notification@marketgraphic.cn>',
        to: 'user@example.com',
        subject: '验证码',
      })
    );
  });

  it('支持 SMTP_FROM 与 SMTP_USER 分离，并支持自定义发件人名称与 587 端口', async () => {
    process.env.SMTP_HOST = 'sg-smtp.qcloudmail.com';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_USER = 'ses-login-user';
    process.env.SMTP_PASS = 'ses-password';
    process.env.SMTP_FROM = 'notification@marketgraphic.cn';
    process.env.SMTP_FROM_NAME = '外贸智友通知';
    sendMailMock.mockResolvedValueOnce({ messageId: 'msg-2' });

    const { sendMail } = await import('../lib/email');
    const ok = await sendMail({
      to: 'buyer@example.com',
      subject: '您的注册验证码',
      html: '<p>654321</p>',
      fromName: '外贸智友',
      replyTo: 'support@marketgraphic.cn',
    });

    expect(ok).toBe(true);
    expect(createTransportMock).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'sg-smtp.qcloudmail.com',
        port: 587,
        secure: false,
        auth: {
          user: 'ses-login-user',
          pass: 'ses-password',
        },
      })
    );
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        from: '"外贸智友" <notification@marketgraphic.cn>',
        replyTo: 'support@marketgraphic.cn',
      })
    );
  });

  it('SMTP 发送抛错时捕获异常并返回 false', async () => {
    process.env.SMTP_HOST = 'smtp.exmail.qq.com';
    process.env.SMTP_PORT = '465';
    process.env.SMTP_USER = 'notification@marketgraphic.cn';
    process.env.SMTP_PASS = 'wrong-pass';
    sendMailMock.mockRejectedValueOnce(new Error('535 Login fail'));

    const { sendMail } = await import('../lib/email');
    const ok = await sendMail({
      to: 'user@example.com',
      subject: 'Test',
      html: '<p>fail</p>',
    });

    expect(ok).toBe(false);
  });

  it('配置腾讯云 SES 并传入 sesTemplate 时优先通过 SES API 发信且不走 SMTP', async () => {
    process.env.COS_SECRET_ID = 'AKID_TEST_123';
    process.env.COS_SECRET_KEY = 'SECRET_KEY_TEST_456';
    process.env.TENCENT_SES_FROM = 'notification@marketgraphic.cn';
    process.env.TENCENT_SES_REGION = 'ap-guangzhou';
    process.env.SMTP_HOST = 'smtp.qq.com';
    process.env.SMTP_USER = 'old@qq.com';
    process.env.SMTP_PASS = 'old-pass';

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          Response: {
            MessageId: 'ses-msg-001',
            RequestId: 'req-001',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const { getTencentSesConfig, sendMail } = await import('../lib/email');
    expect(getTencentSesConfig()).toMatchObject({
      secretId: 'AKID_TEST_123',
      region: 'ap-guangzhou',
      fromEmail: 'notification@marketgraphic.cn',
    });

    const ok = await sendMail({
      to: 'buyer@example.com',
      fromName: '外贸智友',
      subject: '【外贸智友】您的注册验证码',
      html: '<p>fallback</p>',
      sesTemplate: {
        templateId: 76935,
        templateData: { code: '886622' },
      },
    });

    expect(ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('https://ses.tencentcloudapi.com');
    const headers = init?.headers as Record<string, string>;
    expect(headers['X-TC-Action']).toBe('SendEmail');
    expect(headers['X-TC-Region']).toBe('ap-guangzhou');
    expect(headers['Authorization']).toMatch(/^TC3-HMAC-SHA256 Credential=AKID_TEST_123\//);
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({
      FromEmailAddress: '外贸智友 <notification@marketgraphic.cn>',
      Destination: ['buyer@example.com'],
      Subject: '【外贸智友】您的注册验证码',
      TriggerType: 1,
      Template: {
        TemplateID: 76935,
        TemplateData: JSON.stringify({ code: '886622' }),
      },
    });
    expect(createTransportMock).not.toHaveBeenCalled();
  });

  it('腾讯云 SES 返回错误时默认平滑回退到 SMTP 发送', async () => {
    process.env.TENCENT_SES_SECRET_ID = 'AKID_TEST_123';
    process.env.TENCENT_SES_SECRET_KEY = 'SECRET_KEY_TEST_456';
    process.env.TENCENT_SES_FROM = 'notification@marketgraphic.cn';
    process.env.SMTP_HOST = 'smtp.qq.com';
    process.env.SMTP_PORT = '465';
    process.env.SMTP_USER = 'fallback@qq.com';
    process.env.SMTP_PASS = 'fallback-pass';

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          Response: {
            Error: {
              Code: 'FailedOperation.NotAuthenticatedSender',
              Message: 'Template under review',
            },
            RequestId: 'req-err',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    sendMailMock.mockResolvedValueOnce({ messageId: 'smtp-fallback-1' });

    const { sendMail } = await import('../lib/email');
    const ok = await sendMail({
      to: 'buyer@example.com',
      subject: '测试回退',
      html: '<p>fallback html</p>',
      sesTemplate: {
        templateId: 76936,
        templateData: { reportTitle: '测试研报', reportId: '123' },
      },
    });

    expect(ok).toBe(true);
    expect(createTransportMock).toHaveBeenCalledTimes(1);
    expect(sendMailMock).toHaveBeenCalledTimes(1);
  });
});
