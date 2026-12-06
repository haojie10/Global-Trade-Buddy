import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from 'pg';
import { createTestClient, cleanDatabase, createTestUser, createTestReport, mockReqRes } from './helpers/db-test-helper';
import contactsGetHandler from '../pages/api/reports/[id]/contacts';
import unlockContactsHandler from '../pages/api/reports/[id]/unlock-contacts';
import contributeHandler from '../pages/api/contacts/contribute';
import adminContributionsHandler from '../pages/api/admin/contacts/contributions';
import adminReviewHandler from '../pages/api/admin/contacts/review';
import verifySingleHandler from '../pages/api/contacts/verify-single';

describe('Contacts Unlock (5 Credits) & UGC Contribution Review (+10 Credits)', () => {
  let dbClient: Client;
  let normalUser: any;
  let poorUser: any;
  let adminUser: any;
  let customerReport: any;

  beforeAll(async () => {
    dbClient = createTestClient();
    await dbClient.connect();
    await cleanDatabase(dbClient);

    normalUser = await createTestUser(dbClient, {
      email: 'buyer_viewer@gtb.com',
      permanentCredits: 500,
    });

    poorUser = await createTestUser(dbClient, {
      email: 'poor_viewer@gtb.com',
      permanentCredits: 3,
    });

    adminUser = await createTestUser(dbClient, {
      email: 'reviewer_admin@gtb.com',
      role: 'admin',
      permanentCredits: 500,
    });

    customerReport = await createTestReport(dbClient, {
      title: 'Acme Retail 360° 客户调研报告',
      category: 'customer',
      marketRegion: '北美',
      summary: '北美零售渠道分析',
      contentHtml: `<!DOCTYPE html><html><head>
        <meta name="company_name" content="Acme Retail Inc." />
        <meta name="company_website" content="https://www.acmeretail.com" />
      </head><body><h1>Acme Retail</h1></body></html>`,
    });

    // 预置 2 条该企业的 CRM 联系人（含 source_session 与 social_wechat）
    await dbClient.query(
      `INSERT INTO crm_contacts (
         email, company_name, clean_company_name, website_domain, email_domain,
         contact_name, job_title, phone, social_whatsapp, social_wechat, social_linkedin,
         source_session, verify_status
       ) VALUES
       ('alice@acmeretail.com', 'Acme Retail Inc.', 'acme retail', 'acmeretail.com', 'acmeretail.com',
        'Alice Smith', 'VP Purchasing', '+1-555-0100', '+15550100', 'alice_wx', 'https://linkedin.com/in/alice',
        '135th Canton Fair', 'valid'),
       ('bob@acmeretail.com', 'Acme Retail Inc.', 'acme retail', 'acmeretail.com', 'acmeretail.com',
        'Bob Lee', 'Category Buyer', '+1-555-0101', '', '', '',
        '134th Canton Fair', 'unverified')`
    );
  });

  afterAll(async () => {
    await dbClient.end();
  });

  it('1. masks contact details for guests and non-unlocked users while returning count', async () => {
    // 游客请求
    const guest = mockReqRes({ method: 'GET', query: { id: customerReport.id } });
    await contactsGetHandler(guest.req, guest.res);
    expect(guest.getStatus()).toBe(200);
    expect(guest.getJson().count).toBe(2);
    expect(guest.getJson().isUnlocked).toBe(false);
    expect(guest.getJson().contacts).toEqual([]);

    // 已登录但未解锁的普通用户
    const loggedIn = mockReqRes({
      method: 'GET',
      query: { id: customerReport.id },
      session: { userId: normalUser.id, role: 'user' },
    });
    await contactsGetHandler(loggedIn.req, loggedIn.res);
    expect(loggedIn.getStatus()).toBe(200);
    expect(loggedIn.getJson().count).toBe(2);
    expect(loggedIn.getJson().isUnlocked).toBe(false);
    expect(loggedIn.getJson().contacts).toEqual([]);

    // 管理员免扣直接看完整脱去 source_session 的联系人
    const adminRes = mockReqRes({
      method: 'GET',
      query: { id: customerReport.id },
      session: { userId: adminUser.id, role: 'admin' },
    });
    await contactsGetHandler(adminRes.req, adminRes.res);
    expect(adminRes.getStatus()).toBe(200);
    expect(adminRes.getJson().isUnlocked).toBe(true);
    expect(adminRes.getJson().contacts).toHaveLength(2);
    expect(adminRes.getJson().contacts[0].social_wechat).toBeDefined();
    expect(adminRes.getJson().contacts[0].source_session).toBeUndefined();
  });

  it('2. rejects contact unlock when unauthenticated or Credits < 5', async () => {
    const unauth = mockReqRes({ method: 'POST', query: { id: customerReport.id } });
    await unlockContactsHandler(unauth.req, unauth.res);
    expect(unauth.getStatus()).toBe(401);

    const poor = mockReqRes({
      method: 'POST',
      query: { id: customerReport.id },
      session: { userId: poorUser.id, role: 'user' },
    });
    await unlockContactsHandler(poor.req, poor.res);
    expect(poor.getStatus()).toBe(400);
    expect(poor.getJson().error).toContain('Credits 余额不足');
  });

  it('3. deducts 5 Credits once to unlock all contacts for a customer report, then free forever', async () => {
    // 首次解锁：500 -> 495
    const first = mockReqRes({
      method: 'POST',
      query: { id: customerReport.id },
      session: { userId: normalUser.id, role: 'user' },
    });
    await unlockContactsHandler(first.req, first.res);
    expect(first.getStatus()).toBe(200);
    expect(first.getJson().isUnlocked).toBe(true);
    expect(first.getJson().creditsCharged).toBe(5);
    expect(first.getJson().remainingCredits).toBe(495);
    expect(first.getJson().contacts).toHaveLength(2);

    // 重复解锁：0 Credit，余额仍为 495
    const second = mockReqRes({
      method: 'POST',
      query: { id: customerReport.id },
      session: { userId: normalUser.id, role: 'user' },
    });
    await unlockContactsHandler(second.req, second.res);
    expect(second.getStatus()).toBe(200);
    expect(second.getJson().creditsCharged).toBe(0);
    expect(second.getJson().remainingCredits).toBe(495);

    // 之后 GET /contacts 也直接返回完整列表
    const getAfter = mockReqRes({
      method: 'GET',
      query: { id: customerReport.id },
      session: { userId: normalUser.id, role: 'user' },
    });
    await contactsGetHandler(getAfter.req, getAfter.res);
    expect(getAfter.getStatus()).toBe(200);
    expect(getAfter.getJson().isUnlocked).toBe(true);
    expect(getAfter.getJson().contacts).toHaveLength(2);
  });

  it('4. enforces required name/email and blocks public free emails on UGC contact submission', async () => {
    // 缺少姓名
    const missingName = mockReqRes({
      method: 'POST',
      body: { reportId: customerReport.id, email: 'carol@acmeretail.com' },
      session: { userId: normalUser.id, role: 'user' },
    });
    await contributeHandler(missingName.req, missingName.res);
    expect(missingName.getStatus()).toBe(400);

    // 公共邮箱拦截：gmail / qq
    for (const publicEmail of ['carol@gmail.com', 'buyer@qq.com', 'sales@163.com']) {
      const pub = mockReqRes({
        method: 'POST',
        body: { reportId: customerReport.id, contactName: 'Carol', email: publicEmail },
        session: { userId: normalUser.id, role: 'user' },
      });
      await contributeHandler(pub.req, pub.res);
      expect(pub.getStatus()).toBe(400);
      expect(pub.getJson().error).toContain('公共免费邮箱');
    }

    // 库内已存在邮箱拒绝重复提交 (409)
    const dupExisting = mockReqRes({
      method: 'POST',
      body: { reportId: customerReport.id, contactName: 'Alice Dup', email: 'ALICE@acmeretail.com' },
      session: { userId: normalUser.id, role: 'user' },
    });
    await contributeHandler(dupExisting.req, dupExisting.res);
    expect(dupExisting.getStatus()).toBe(409);
  });

  it('5. accepts valid UGC contacts and rewards +10 Credits cumulatively upon admin approval (idempotent)', async () => {
    // 提交第 1 条合法企业联系人（含电话、WhatsApp、微信、LinkedIn 选填）
    const sub1 = mockReqRes({
      method: 'POST',
      body: {
        reportId: customerReport.id,
        contactName: 'Carol Chen',
        email: 'carol.chen@acmeretail.com',
        jobTitle: 'Sourcing Director',
        phone: '+1-555-0199',
        socialWhatsapp: '+15550199',
        socialWechat: 'carol_sourcing',
        socialLinkedin: 'https://linkedin.com/in/carolchen',
      },
      session: { userId: normalUser.id, role: 'user' },
    });
    await contributeHandler(sub1.req, sub1.res);
    expect(sub1.getStatus()).toBe(201);
    const contribId1 = sub1.getJson().contribution.id;

    // 同一邮箱仍在 pending 中不能重复提交
    const dupPending = mockReqRes({
      method: 'POST',
      body: {
        reportId: customerReport.id,
        contactName: 'Carol Again',
        email: 'carol.chen@acmeretail.com',
      },
      session: { userId: normalUser.id, role: 'user' },
    });
    await contributeHandler(dupPending.req, dupPending.res);
    expect(dupPending.getStatus()).toBe(409);

    // 提交第 2 条与第 3 条联系人（验证累计奖励与驳回分支）
    const sub2 = mockReqRes({
      method: 'POST',
      body: {
        reportId: customerReport.id,
        contactName: 'David Wang',
        email: 'david.wang@acmeretail.com',
      },
      session: { userId: normalUser.id, role: 'user' },
    });
    await contributeHandler(sub2.req, sub2.res);
    expect(sub2.getStatus()).toBe(201);
    const contribId2 = sub2.getJson().contribution.id;

    const sub3 = mockReqRes({
      method: 'POST',
      body: {
        reportId: customerReport.id,
        contactName: 'Fake Person',
        email: 'fake@acmeretail.com',
      },
      session: { userId: normalUser.id, role: 'user' },
    });
    await contributeHandler(sub3.req, sub3.res);
    expect(sub3.getStatus()).toBe(201);
    const contribId3 = sub3.getJson().contribution.id;

    // 非管理员无法访问审核列表或审核接口
    const forbiddenList = mockReqRes({
      method: 'GET',
      session: { userId: normalUser.id, role: 'user' },
    });
    await adminContributionsHandler(forbiddenList.req, forbiddenList.res);
    expect(forbiddenList.getStatus()).toBe(403);

    // 管理员查看待审核列表
    const adminList = mockReqRes({
      method: 'GET',
      query: { status: 'pending' },
      session: { userId: adminUser.id, role: 'admin' },
    });
    await adminContributionsHandler(adminList.req, adminList.res);
    expect(adminList.getStatus()).toBe(200);
    expect(adminList.getJson().counts.pending).toBe(3);

    // 管理员审核通过第 1 条：495 -> 505，并写入 crm_contacts（含 social_wechat）
    const approve1 = mockReqRes({
      method: 'POST',
      body: { contributionId: contribId1, action: 'approve', reviewNote: '邮箱核验真实有效' },
      session: { userId: adminUser.id, role: 'admin' },
    });
    await adminReviewHandler(approve1.req, approve1.res);
    expect(approve1.getStatus()).toBe(200);
    expect(approve1.getJson().rewardGranted).toBe(10);

    // 重复审核同一条必须返回 409，绝不重复发点
    const approve1Again = mockReqRes({
      method: 'POST',
      body: { contributionId: contribId1, action: 'approve' },
      session: { userId: adminUser.id, role: 'admin' },
    });
    await adminReviewHandler(approve1Again.req, approve1Again.res);
    expect(approve1Again.getStatus()).toBe(409);

    // 管理员审核通过第 2 条：505 -> 515（持续累计）
    const approve2 = mockReqRes({
      method: 'POST',
      body: { contributionId: contribId2, action: 'approve' },
      session: { userId: adminUser.id, role: 'admin' },
    });
    await adminReviewHandler(approve2.req, approve2.res);
    expect(approve2.getStatus()).toBe(200);

    // 管理员驳回第 3 条：余额保持 515，不入 crm_contacts
    const reject3 = mockReqRes({
      method: 'POST',
      body: { contributionId: contribId3, action: 'reject', reviewNote: '查无此人' },
      session: { userId: adminUser.id, role: 'admin' },
    });
    await adminReviewHandler(reject3.req, reject3.res);
    expect(reject3.getStatus()).toBe(200);

    // 验证提交者最终余额为 515
    const userBal = await dbClient.query('SELECT permanent_credits FROM users WHERE id = $1', [normalUser.id]);
    expect(userBal.rows[0].permanent_credits).toBe(515);

    // 验证报告联系人列表已包含新审核通过的 2 人（共 4 人），且保留了微信字段
    const getUpdated = mockReqRes({
      method: 'GET',
      query: { id: customerReport.id },
      session: { userId: normalUser.id, role: 'user' },
    });
    await contactsGetHandler(getUpdated.req, getUpdated.res);
    expect(getUpdated.getStatus()).toBe(200);
    expect(getUpdated.getJson().count).toBe(4);
    const carol = getUpdated.getJson().contacts.find((c: any) => c.email === 'carol.chen@acmeretail.com');
    expect(carol).toBeDefined();
    expect(carol.social_wechat).toBe('carol_sourcing');
    expect(carol.social_whatsapp).toBe('+15550199');
  });

  it('6. restricts /api/contacts/verify-single to admin users only', async () => {
    const guestRes = mockReqRes({
      method: 'POST',
      body: { email: 'alice@acmeretail.com' },
    });
    await verifySingleHandler(guestRes.req, guestRes.res);
    expect(guestRes.getStatus()).toBe(403);

    const userRes = mockReqRes({
      method: 'POST',
      body: { email: 'alice@acmeretail.com' },
      session: { userId: normalUser.id, role: 'user' },
    });
    await verifySingleHandler(userRes.req, userRes.res);
    expect(userRes.getStatus()).toBe(403);

    const adminRes = mockReqRes({
      method: 'POST',
      body: { email: 'not-an-email' },
      session: { userId: adminUser.id, role: 'admin' },
    });
    await verifySingleHandler(adminRes.req, adminRes.res);
    expect(adminRes.getStatus()).toBe(200);
    expect(adminRes.getJson().status).toBe('invalid');
  });

  it('7. hides invalid contacts on frontend while ordering valid > risky > unverified', async () => {
    await dbClient.query(
      `INSERT INTO crm_contacts (
         email, company_name, clean_company_name, website_domain, email_domain,
         contact_name, verify_status
       ) VALUES
       ('risky@acmeretail.com', 'Acme Retail Inc.', 'acme retail', 'acmeretail.com', 'acmeretail.com',
        'Risky Buyer', 'risky'),
       ('dead@acmeretail.com', 'Acme Retail Inc.', 'acme retail', 'acmeretail.com', 'acmeretail.com',
        'Dead Email', 'invalid')
       ON CONFLICT (email) DO UPDATE SET verify_status = EXCLUDED.verify_status`
    );

    const adminRes = mockReqRes({
      method: 'GET',
      query: { id: customerReport.id },
      session: { userId: adminUser.id, role: 'admin' },
    });
    await contactsGetHandler(adminRes.req, adminRes.res);
    expect(adminRes.getStatus()).toBe(200);
    const list = adminRes.getJson().contacts;
    const emails = list.map((c: any) => c.email);
    expect(emails).not.toContain('dead@acmeretail.com');
    expect(emails).toContain('risky@acmeretail.com');

    const validIdx = list.findIndex((c: any) => c.verify_status === 'valid');
    const riskyIdx = list.findIndex((c: any) => c.verify_status === 'risky');
    const unverifiedIdx = list.findIndex((c: any) => c.verify_status === 'unverified');
    expect(validIdx).toBeGreaterThanOrEqual(0);
    expect(riskyIdx).toBeGreaterThan(validIdx);
    expect(unverifiedIdx).toBeGreaterThan(riskyIdx);
  });
});
