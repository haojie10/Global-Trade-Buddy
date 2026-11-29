import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from 'pg';
import { createTestClient, cleanDatabase, createTestUser, createTestReport, mockReqRes } from './helpers/db-test-helper';
import signupHandler from '../pages/api/auth/signup';
import favoriteHandler from '../pages/api/user/favorite';
import downloadHandler from '../pages/api/user/report-download';
import reportDetailHandler from '../pages/api/user/report-detail';
import { processInvitation } from '../pages/api/user/invite';
import { resolveSsrAuth } from '../lib/ssr-auth';
import { encodeSession } from '../lib/auth';

describe('End-to-End Unified Credit User Journey Test', () => {
  let dbClient: Client;
  let testReport: any;

  beforeAll(async () => {
    dbClient = createTestClient();
    await dbClient.connect();
    await cleanDatabase(dbClient);

    testReport = await createTestReport(dbClient, {
      title: '北美头部五金零售商家得宝深度调研',
      category: 'customer',
      marketRegion: '北美',
      summary: '家得宝全渠道供应链准入与在华采购指南',
      contentHtml: '<h1>家得宝深度透析</h1><p>核心品类包含工具、建材、紧固件等...</p>',
    });
  });

  afterAll(async () => {
    await dbClient.end();
  });

  it('Complete Lifecycle: Signup (500) -> Free Read -> Favorite -> Download (-10 & Free Re-download) -> Referral (+100 each)', async () => {
    // 1. 注册新用户自动发放 500 Credits
    const signupEmail = 'e2e_user@gtb.com';
    await dbClient.query(
      `INSERT INTO email_verifications (email, code, expired_at) 
       VALUES ($1, '123456', NOW() + INTERVAL '100 years')`,
      [signupEmail]
    );

    const { req: sReq, res: sRes, getStatus: sStatus, getJson: sJson } = mockReqRes({
      method: 'POST',
      body: {
        nickname: '新用户',
        email: signupEmail,
        password: 'Password123!',
        code: '123456',
      },
    });

    await signupHandler(sReq, sRes);
    expect(sStatus()).toBe(200);
    const signupData = sJson();
    expect(signupData.user.credits).toBe(500);
    const newUserId = signupData.user.id;
    const cookieHeader = `gtb_session=${encodeSession({ userId: newUserId, role: 'user' })}`;

    // 2. SSR Auth 正确读出 500 Credits
    const ssrAuth = await resolveSsrAuth({ req: { headers: { cookie: cookieHeader } } } as any, dbClient as any);
    expect(ssrAuth.credits).toBe(500);

    // 3. 登录后免费在线阅读报告全文（0 Credit）
    const { req: dReq, res: dRes, getStatus: dStatus, getJson: dJson } = mockReqRes({
      method: 'GET',
      headers: { cookie: cookieHeader },
      query: { reportId: testReport.id },
    });
    await reportDetailHandler(dReq, dRes);
    expect(dStatus()).toBe(200);
    expect(dJson().isUnlocked).toBe(true);
    expect(dJson().content_html).toContain('家得宝深度透析');

    // 4. 登录即可直接收藏加入图谱
    const { req: favReq, res: favRes, getStatus: favStatus, getJson: favJson } = mockReqRes({
      method: 'POST',
      headers: { cookie: cookieHeader },
      body: { reportId: testReport.id },
    });
    await favoriteHandler(favReq, favRes);
    expect(favStatus()).toBe(200);
    expect(favJson().status).toBe('added');

    // 5. 首次下载离线 HTML 报告：扣 10 Credits（500 -> 490）
    const { req: downReq1, res: downRes1, getStatus: downStatus1, getData: downData1 } = mockReqRes({
      method: 'GET',
      headers: { cookie: cookieHeader },
      query: { reportId: testReport.id },
    });
    await downloadHandler(downReq1, downRes1);
    expect(downStatus1()).toBe(200);
    expect(downData1()).toContain('北美头部五金零售商家得宝深度调研');

    const afterDown1 = await dbClient.query('SELECT permanent_credits FROM users WHERE id = $1', [newUserId]);
    expect(afterDown1.rows[0].permanent_credits).toBe(490);

    // 6. 再次下载同一报告：免费复下（仍为 490）
    const { req: downReq2, res: downRes2, getStatus: downStatus2 } = mockReqRes({
      method: 'GET',
      headers: { cookie: cookieHeader },
      query: { reportId: testReport.id },
    });
    await downloadHandler(downReq2, downRes2);
    expect(downStatus2()).toBe(200);

    const afterDown2 = await dbClient.query('SELECT permanent_credits FROM users WHERE id = $1', [newUserId]);
    expect(afterDown2.rows[0].permanent_credits).toBe(490);

    // 7. 邀请好友：双方各得 +100 Credits
    const friend1 = await createTestUser(dbClient, {
      phoneNumber: '13811112222',
      permanentCredits: 500,
    });
    const inviteRes = await processInvitation(newUserId, friend1.id, dbClient);
    expect(inviteRes.success).toBe(true);

    const inviterFinal = await dbClient.query('SELECT permanent_credits FROM users WHERE id = $1', [newUserId]);
    const friendFinal = await dbClient.query('SELECT permanent_credits FROM users WHERE id = $1', [friend1.id]);
    expect(inviterFinal.rows[0].permanent_credits).toBe(590);
    expect(friendFinal.rows[0].permanent_credits).toBe(600);
  });
});
