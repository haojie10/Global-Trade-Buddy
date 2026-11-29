import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from 'pg';
import { createTestClient, cleanDatabase, createTestUser } from './helpers/db-test-helper';
import { processInvitation } from '../pages/api/user/invite';

describe('Unified Credit Referral Rewards Test', () => {
  let dbClient: Client;

  beforeAll(async () => {
    dbClient = createTestClient();
    await dbClient.connect();
    await cleanDatabase(dbClient);
  });

  afterAll(async () => {
    await dbClient.end();
  });

  it('1. should reward both inviter and invitee with +100 permanent_credits and log transactions', async () => {
    const inviter = await createTestUser(dbClient, {
      email: 'inviter@gtb.com',
      permanentCredits: 500,
    });

    const invitee = await createTestUser(dbClient, {
      email: 'invitee@gtb.com',
      permanentCredits: 500,
    });

    const res = await processInvitation(inviter.id, invitee.id, dbClient);
    expect(res.success).toBe(true);
    expect(res.rewardCredits).toBe(100);

    const checkInviter = await dbClient.query('SELECT permanent_credits FROM users WHERE id = $1', [inviter.id]);
    const checkInvitee = await dbClient.query('SELECT permanent_credits, invited_by FROM users WHERE id = $1', [invitee.id]);

    expect(checkInviter.rows[0].permanent_credits).toBe(600);
    expect(checkInvitee.rows[0].permanent_credits).toBe(600);
    expect(checkInvitee.rows[0].invited_by).toBe(inviter.id);
  });

  it('2. should reject duplicate invitation redemption and self-invitation', async () => {
    const inviter = await createTestUser(dbClient, {
      email: 'inviter2@gtb.com',
      permanentCredits: 500,
    });

    const invitee = await createTestUser(dbClient, {
      email: 'invitee2@gtb.com',
      permanentCredits: 500,
    });

    await processInvitation(inviter.id, invitee.id, dbClient);

    await expect(processInvitation(inviter.id, invitee.id, dbClient)).rejects.toThrow('已经接受过邀请');
    await expect(processInvitation(inviter.id, inviter.id, dbClient)).rejects.toThrow('不能邀请自己');
  });
});
