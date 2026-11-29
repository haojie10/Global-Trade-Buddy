import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from 'pg';
import { createTestClient, cleanDatabase, createTestUser, createTestReport, mockReqRes } from './helpers/db-test-helper';
import downloadHandler from '../pages/api/user/report-download';

describe('Report HTML Download API Test (Unified Credits)', () => {
  let dbClient: Client;
  let testUser: any;
  let adminUser: any;
  let reportA: any;
  let reportB: any;

  beforeAll(async () => {
    dbClient = createTestClient();
    await dbClient.connect();
    await cleanDatabase(dbClient);

    testUser = await createTestUser(dbClient, {
      email: 'downloader@gtb.com',
      permanentCredits: 15,
    });

    adminUser = await createTestUser(dbClient, {
      email: 'admin_down@gtb.com',
      role: 'admin',
      permanentCredits: 0,
    });

    reportA = await createTestReport(dbClient, {
      title: '已解锁的优质出海研报',
      category: 'customer',
      marketRegion: '北美',
      summary: '针对北美大买家的深度透析',
      contentHtml: '<h2>供应链深度分析</h2><p>核心供应商准入名单...</p>',
    });

    reportB = await createTestReport(dbClient, {
      title: '欧洲高精度螺栓认证报告',
      category: 'product',
      marketRegion: '欧洲',
      summary: '欧洲高精度螺栓认证要求',
      contentHtml: '<h2>核心参数</h2><p>认证标准...</p>',
    });
  });

  afterAll(async () => {
    await dbClient.end();
  });

  it('1. should reject unauthenticated requests with 401', async () => {
    const { req, res, getStatus } = mockReqRes({
      method: 'GET',
      query: { reportId: reportA.id },
    });

    await downloadHandler(req, res);
    expect(getStatus()).toBe(401);
  });

  it('2. should deduct 10 Credits on first download and return full HTML without prior unlock', async () => {
    let sentData = '';
    const headers: Record<string, string> = {};
    const { req, res, getStatus } = mockReqRes({
      method: 'GET',
      query: { reportId: reportA.id },
      session: { userId: testUser.id, role: 'user' },
    });

    res.setHeader = (k: string, v: string) => {
      headers[k] = v;
      return res;
    };
    res.send = (data: string) => {
      sentData = data;
      return res;
    };

    await downloadHandler(req, res);
    expect(getStatus()).toBe(200);
    expect(sentData).toContain('已解锁的优质出海研报');
    expect(sentData).toContain('供应链深度分析');
    expect(sentData).toContain('GlobalTradeBuddy');
    expect(headers['X-Credits-Charged']).toBe('10');
    expect(headers['X-Credits-Remaining']).toBe('5');

    const userInDb = await dbClient.query('SELECT permanent_credits FROM users WHERE id = $1', [testUser.id]);
    expect(userInDb.rows[0].permanent_credits).toBe(5);
  });

  it('3. should allow free re-download of the same report without deducting Credits again', async () => {
    let sentData = '';
    const headers: Record<string, string> = {};
    const { req, res, getStatus } = mockReqRes({
      method: 'GET',
      query: { reportId: reportA.id },
      session: { userId: testUser.id, role: 'user' },
    });

    res.setHeader = (k: string, v: string) => {
      headers[k] = v;
      return res;
    };
    res.send = (data: string) => {
      sentData = data;
      return res;
    };

    await downloadHandler(req, res);
    expect(getStatus()).toBe(200);
    expect(sentData).toContain('已解锁的优质出海研报');
    expect(headers['X-Credits-Charged']).toBe('0');
    expect(headers['X-Credits-Remaining']).toBe('5');

    const userInDb = await dbClient.query('SELECT permanent_credits FROM users WHERE id = $1', [testUser.id]);
    expect(userInDb.rows[0].permanent_credits).toBe(5);
  });

  it('4. should reject downloading a new report when Credits < 10 with 400', async () => {
    const { req, res, getStatus, getJson } = mockReqRes({
      method: 'GET',
      query: { reportId: reportB.id },
      session: { userId: testUser.id, role: 'user' },
    });

    await downloadHandler(req, res);
    expect(getStatus()).toBe(400);
    expect(getJson().error).toContain('Credits 余额不足');
  });

  it('5. should allow admin to download without Credits deduction', async () => {
    let sentData = '';
    const { req, res, getStatus } = mockReqRes({
      method: 'GET',
      query: { reportId: reportB.id },
      session: { userId: adminUser.id, role: 'admin' },
    });

    res.send = (data: string) => {
      sentData = data;
      return res;
    };

    await downloadHandler(req, res);
    expect(getStatus()).toBe(200);
    expect(sentData).toContain('欧洲高精度螺栓认证报告');
  });
});
