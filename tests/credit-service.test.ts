import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { Client } from 'pg';
import { createTestClient, cleanDatabase, createTestUser } from './helpers/db-test-helper';
import {
  CREDIT_RULES,
  isPublicEmailDomain,
  validateCorporateEmail,
  getUserCredits,
  deductCredits,
  grantCredits,
  InsufficientCreditsError,
} from '../lib/credit-service';

describe('Unified Credit Service & Rules', () => {
  let dbClient: Client;

  beforeAll(async () => {
    dbClient = createTestClient();
    await dbClient.connect();
  });

  afterAll(async () => {
    await dbClient.end();
  });

  beforeEach(async () => {
    await cleanDatabase(dbClient);
  });

  it('exposes exact agreed CREDIT_RULES constants', () => {
    expect(CREDIT_RULES.SIGNUP_BONUS).toBe(500);
    expect(CREDIT_RULES.INVITE_BONUS).toBe(100);
    expect(CREDIT_RULES.REPORT_DOWNLOAD_COST).toBe(10);
    expect(CREDIT_RULES.CONTACT_UNLOCK_COST).toBe(5);
    expect(CREDIT_RULES.CONTACT_CONTRIBUTION_REWARD).toBe(10);
  });

  it('detects and blocks public/free email domains while accepting corporate emails', () => {
    expect(isPublicEmailDomain('buyer@gmail.com')).toBe(true);
    expect(isPublicEmailDomain('test@QQ.COM')).toBe(true);
    expect(isPublicEmailDomain('sales@163.com')).toBe(true);
    expect(isPublicEmailDomain('person@outlook.com')).toBe(true);
    expect(isPublicEmailDomain('person@yahoo.co.jp')).toBe(true);
    expect(isPublicEmailDomain('person@foxmail.com')).toBe(true);
    expect(isPublicEmailDomain('person@icloud.com')).toBe(true);

    expect(isPublicEmailDomain('jane.doe@homedepot.com')).toBe(false);
    expect(isPublicEmailDomain('buyer@hornbach.de')).toBe(false);

    expect(validateCorporateEmail('not-an-email').valid).toBe(false);
    expect(validateCorporateEmail('buyer@gmail.com').valid).toBe(false);
    expect(validateCorporateEmail('buyer@homedepot.com').valid).toBe(true);
  });

  it('deducts subscription_credits first, then spills over to permanent_credits, and writes transaction log', async () => {
    const user = await createTestUser(dbClient, {
      email: 'dual-pool@gtb.com',
      permanentCredits: 500,
      subscriptionCredits: 7,
    });

    await dbClient.query('BEGIN');
    const result = await deductCredits(dbClient, {
      userId: user.id,
      amount: 10,
      txType: 'report_download',
      refId: 'rep-1',
      description: '下载报告',
    });
    await dbClient.query('COMMIT');

    expect(result.subscriptionCredits).toBe(0);
    expect(result.permanentCredits).toBe(497);
    expect(result.totalCredits).toBe(497);

    const balance = await getUserCredits(dbClient, user.id);
    expect(balance.totalCredits).toBe(497);

    const txRes = await dbClient.query(
      'SELECT delta, balance_after, tx_type, ref_id FROM credit_transactions WHERE user_id = $1',
      [user.id]
    );
    expect(txRes.rows).toHaveLength(1);
    expect(txRes.rows[0].delta).toBe(-10);
    expect(txRes.rows[0].balance_after).toBe(497);
    expect(txRes.rows[0].tx_type).toBe('report_download');
    expect(txRes.rows[0].ref_id).toBe('rep-1');
  });

  it('throws InsufficientCreditsError when balance is too low and leaves balance unchanged', async () => {
    const user = await createTestUser(dbClient, {
      email: 'low-balance@gtb.com',
      permanentCredits: 4,
      subscriptionCredits: 0,
    });

    await dbClient.query('BEGIN');
    await expect(
      deductCredits(dbClient, {
        userId: user.id,
        amount: 5,
        txType: 'contact_unlock',
        refId: 'rep-2',
      })
    ).rejects.toBeInstanceOf(InsufficientCreditsError);
    await dbClient.query('ROLLBACK');

    const balance = await getUserCredits(dbClient, user.id);
    expect(balance.totalCredits).toBe(4);
  });

  it('grants permanent_credits cumulatively with no artificial cap and logs each reward', async () => {
    const user = await createTestUser(dbClient, {
      email: 'contributor@gtb.com',
      permanentCredits: 500,
      subscriptionCredits: 0,
    });

    for (let i = 1; i <= 3; i++) {
      await dbClient.query('BEGIN');
      await grantCredits(dbClient, {
        userId: user.id,
        amount: CREDIT_RULES.CONTACT_CONTRIBUTION_REWARD,
        txType: 'contact_contribution',
        refId: `contrib-${i}`,
        description: `联系人贡献奖励 #${i}`,
      });
      await dbClient.query('COMMIT');
    }

    const balance = await getUserCredits(dbClient, user.id);
    expect(balance.permanentCredits).toBe(530);
    expect(balance.totalCredits).toBe(530);

    const txRes = await dbClient.query(
      'SELECT COUNT(*)::int AS cnt, SUM(delta)::int AS total_delta FROM credit_transactions WHERE user_id = $1',
      [user.id]
    );
    expect(txRes.rows[0].cnt).toBe(3);
    expect(txRes.rows[0].total_delta).toBe(30);
  });
});
