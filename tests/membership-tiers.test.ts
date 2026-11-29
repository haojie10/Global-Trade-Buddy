import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from 'pg';
import { createTestClient, cleanDatabase, createTestUser, mockReqRes } from './helpers/db-test-helper';
import signupHandler from '../pages/api/auth/signup';
import { resolveSsrAuth } from '../lib/ssr-auth';
import { encodeSession } from '../lib/auth';

describe('Unified Credit Signup & SSR Auth Test', () => {
  let dbClient: Client;

  beforeAll(async () => {
    dbClient = createTestClient();
    await dbClient.connect();
    await cleanDatabase(dbClient);

    await dbClient.query(
      `INSERT INTO email_verifications (email, code, expired_at) 
       VALUES ('tier_user@gtb.com', '123456', NOW() + INTERVAL '100 years')`
    );
  });

  afterAll(async () => {
    await dbClient.end();
  });

  it('1. should grant 500 permanent_credits upon signup and record signup_bonus transaction', async () => {
    const { req, res, getStatus, getJson } = mockReqRes({
      method: 'POST',
      body: {
        nickname: '新用户',
        email: 'tier_user@gtb.com',
        password: 'Password123!',
        code: '123456',
      },
    });

    await signupHandler(req, res);
    expect(getStatus()).toBe(200);
    const json = getJson();
    expect(json.success).toBe(true);
    expect(json.user.credits).toBe(500);
    expect(json.user.permanentCredits).toBe(500);
    expect(json.user.subscriptionCredits).toBe(0);
    expect(json.user.memberType).toBe('free');

    const txRes = await dbClient.query(
      `SELECT delta, tx_type FROM credit_transactions WHERE user_id = $1`,
      [json.user.id]
    );
    expect(txRes.rows).toHaveLength(1);
    expect(txRes.rows[0].delta).toBe(500);
    expect(txRes.rows[0].tx_type).toBe('signup_bonus');
  });

  it('2. should correctly resolve SSR auth with merged credits (permanent + subscription)', async () => {
    const testUser = await createTestUser(dbClient, {
      email: 'ssr_test@gtb.com',
      permanentCredits: 480,
      subscriptionCredits: 120,
      memberType: 'free',
    });

    const sessionCookie = encodeSession({ userId: testUser.id, role: 'user' });
    const mockContext = {
      req: { headers: { cookie: `gtb_session=${sessionCookie}` } },
      res: {},
    } as any;

    const auth = await resolveSsrAuth(mockContext, dbClient as any);
    expect(auth.userId).toBe(testUser.id);
    expect(auth.credits).toBe(600);
    expect(auth.permanentCredits).toBe(480);
    expect(auth.subscriptionCredits).toBe(120);
    expect(auth.freeQuota).toBe(600);
  });
});
