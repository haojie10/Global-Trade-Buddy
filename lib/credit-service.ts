import { PoolClient, Client } from 'pg';
import {
  CREDIT_RULES,
  CreditTxType,
  PUBLIC_EMAIL_DOMAINS,
  extractEmailDomain,
  isPublicEmailDomain,
  validateCorporateEmail,
} from './credit-rules';

export {
  CREDIT_RULES,
  PUBLIC_EMAIL_DOMAINS,
  extractEmailDomain,
  isPublicEmailDomain,
  validateCorporateEmail,
};
export type { CreditTxType };

export type DbQueryable = Pick<PoolClient, 'query'> | Pick<Client, 'query'>;

export interface CreditBalance {
  permanentCredits: number;
  subscriptionCredits: number;
  totalCredits: number;
}

export class InsufficientCreditsError extends Error {
  public readonly required: number;
  public readonly available: number;

  constructor(required: number, available: number, message?: string) {
    super(message || `Credits 余额不足（需要 ${required} Credits，当前剩余 ${available} Credits）`);
    this.name = 'InsufficientCreditsError';
    this.required = required;
    this.available = available;
  }
}

export async function getUserCredits(dbClient: DbQueryable, userId: string): Promise<CreditBalance> {
  const res = await dbClient.query(
    'SELECT COALESCE(permanent_credits, 0) AS permanent_credits, COALESCE(subscription_credits, 0) AS subscription_credits FROM users WHERE id = $1',
    [userId]
  );
  if (res.rows.length === 0) {
    throw new Error('用户不存在');
  }
  const permanentCredits = Number(res.rows[0].permanent_credits || 0);
  const subscriptionCredits = Number(res.rows[0].subscription_credits || 0);
  return {
    permanentCredits,
    subscriptionCredits,
    totalCredits: permanentCredits + subscriptionCredits,
  };
}

/**
 * 扣除用户 Credits（需在外部事务中调用，内部通过 FOR UPDATE 锁行保证并发安全）
 * 优先扣除 subscription_credits，不足部分扣除 permanent_credits
 */
export async function deductCredits(
  dbClient: DbQueryable,
  params: {
    userId: string;
    amount: number;
    txType: CreditTxType;
    refId?: string | null;
    description?: string | null;
  }
): Promise<CreditBalance> {
  const { userId, amount, txType, refId = null, description = null } = params;
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new Error('扣减点数必须为正整数');
  }

  const userRes = await dbClient.query(
    'SELECT COALESCE(permanent_credits, 0) AS permanent_credits, COALESCE(subscription_credits, 0) AS subscription_credits FROM users WHERE id = $1 FOR UPDATE',
    [userId]
  );

  if (userRes.rows.length === 0) {
    throw new Error('用户不存在');
  }

  const currentPerm = Number(userRes.rows[0].permanent_credits || 0);
  const currentSub = Number(userRes.rows[0].subscription_credits || 0);
  const totalAvailable = currentPerm + currentSub;

  if (totalAvailable < amount) {
    throw new InsufficientCreditsError(amount, totalAvailable);
  }

  const deductFromSub = Math.min(currentSub, amount);
  const deductFromPerm = amount - deductFromSub;

  const nextSub = currentSub - deductFromSub;
  const nextPerm = currentPerm - deductFromPerm;
  const nextTotal = nextSub + nextPerm;

  await dbClient.query(
    'UPDATE users SET subscription_credits = $1, permanent_credits = $2 WHERE id = $3',
    [nextSub, nextPerm, userId]
  );

  await dbClient.query(
    `INSERT INTO credit_transactions (user_id, delta, balance_after, tx_type, ref_id, description)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [userId, -amount, nextTotal, txType, refId, description]
  );

  return {
    permanentCredits: nextPerm,
    subscriptionCredits: nextSub,
    totalCredits: nextTotal,
  };
}

/**
 * 发放用户 Credits（入账至永久点数 permanent_credits，并写入流水）
 */
export async function grantCredits(
  dbClient: DbQueryable,
  params: {
    userId: string;
    amount: number;
    txType: CreditTxType;
    refId?: string | null;
    description?: string | null;
  }
): Promise<CreditBalance> {
  const { userId, amount, txType, refId = null, description = null } = params;
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new Error('发放点数必须为正整数');
  }

  const userRes = await dbClient.query(
    'SELECT COALESCE(permanent_credits, 0) AS permanent_credits, COALESCE(subscription_credits, 0) AS subscription_credits FROM users WHERE id = $1 FOR UPDATE',
    [userId]
  );

  if (userRes.rows.length === 0) {
    throw new Error('用户不存在');
  }

  const currentPerm = Number(userRes.rows[0].permanent_credits || 0);
  const currentSub = Number(userRes.rows[0].subscription_credits || 0);

  const nextPerm = currentPerm + amount;
  const nextTotal = nextPerm + currentSub;

  await dbClient.query(
    'UPDATE users SET permanent_credits = $1 WHERE id = $2',
    [nextPerm, userId]
  );

  await dbClient.query(
    `INSERT INTO credit_transactions (user_id, delta, balance_after, tx_type, ref_id, description)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [userId, amount, nextTotal, txType, refId, description]
  );

  return {
    permanentCredits: nextPerm,
    subscriptionCredits: currentSub,
    totalCredits: nextTotal,
  };
}
