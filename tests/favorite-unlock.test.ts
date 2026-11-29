import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from 'pg';
import { createTestClient, cleanDatabase, createTestUser, createTestReport, mockReqRes } from './helpers/db-test-helper';
import favoriteHandler from '../pages/api/user/favorite';
import { encodeSession } from '../lib/auth';

describe('Favorite Permission Test (Free Online Reading Mode)', () => {
  let dbClient: Client;
  let freeUserId: string;
  let adminUserId: string;
  let testReportId: string;

  beforeAll(async () => {
    dbClient = createTestClient();
    await dbClient.connect();
    await cleanDatabase(dbClient);

    const freeUser = await createTestUser(dbClient, {
      phoneNumber: '13800001111',
      permanentCredits: 500,
    });
    freeUserId = freeUser.id;

    const adminUser = await createTestUser(dbClient, {
      phoneNumber: '13800002222',
      role: 'admin',
      permanentCredits: 500,
    });
    adminUserId = adminUser.id;

    const report = await createTestReport(dbClient, {
      title: '行业调研报告-收藏权限测试',
      category: 'customer',
    });
    testReportId = report.id;
  });

  afterAll(async () => {
    await dbClient.end();
  });

  it('1. should reject unauthenticated favorite request with 401', async () => {
    const { req, res, getStatus } = mockReqRes({
      method: 'POST',
      body: { reportId: testReportId },
    });

    await favoriteHandler(req, res);
    expect(getStatus()).toBe(401);
  });

  it('2. should allow authenticated normal user to favorite directly without unlocking', async () => {
    const token = encodeSession({ userId: freeUserId, role: 'user' });
    const { req, res, getStatus, getJson } = mockReqRes({
      method: 'POST',
      headers: { cookie: `gtb_session=${token}` },
      body: { reportId: testReportId },
    });

    await favoriteHandler(req, res);
    expect(getStatus()).toBe(200);
    expect(getJson().status).toBe('added');
  });

  it('3. should allow admin to favorite directly', async () => {
    const newReport = await createTestReport(dbClient, {
      title: '管理员直接收藏报告测试',
      category: 'product',
    });

    const token = encodeSession({ userId: adminUserId, role: 'admin' });
    const { req, res, getStatus, getJson } = mockReqRes({
      method: 'POST',
      headers: { cookie: `gtb_session=${token}` },
      body: { reportId: newReport.id },
    });

    await favoriteHandler(req, res);
    expect(getStatus()).toBe(200);
    expect(getJson().status).toBe('added');
  });
});
