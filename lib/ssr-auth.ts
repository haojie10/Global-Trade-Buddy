import { GetServerSidePropsContext } from 'next';
import { PoolClient } from 'pg';
import { getSession, Session } from './auth';

export interface SsrAuthResult {
  userId: string | null;
  userRole: string;
  credits: number;
  permanentCredits: number;
  subscriptionCredits: number;
  /** 向后兼容字段，统一映射到总 credits */
  freeQuota: number;
  /** 向后兼容字段 */
  downloadQuota: number;
  memberType: string;
  nickname: string;
  email: string;
  session: Session | null;
}

const GUEST_AUTH: SsrAuthResult = {
  userId: null,
  userRole: 'guest',
  credits: 0,
  permanentCredits: 0,
  subscriptionCredits: 0,
  freeQuota: 0,
  downloadQuota: 0,
  memberType: 'free',
  nickname: '',
  email: '',
  session: null,
};

/**
 * 统一的 SSR 会话解析入口
 * 从经过 HMAC 签名的 gtb_session cookie 中读取用户身份与统一 Credit 余额。
 */
export async function resolveSsrAuth(
  context: GetServerSidePropsContext,
  dbClient: PoolClient
): Promise<SsrAuthResult> {
  let session: Session | null = null;

  try {
    session = getSession(context.req as any);
  } catch {
    return { ...GUEST_AUTH };
  }

  if (!session) {
    return { ...GUEST_AUTH };
  }

  try {
    const userRes = await dbClient.query(
      `SELECT id, role,
              COALESCE(permanent_credits, 0) AS permanent_credits,
              COALESCE(subscription_credits, 0) AS subscription_credits,
              free_quota, download_quota, member_type, nickname, email
       FROM users
       WHERE id = $1`,
      [session.userId]
    );
    if (userRes.rows.length === 0) {
      return { ...GUEST_AUTH };
    }
    const user = userRes.rows[0];
    const permanentCredits = Number(user.permanent_credits || 0);
    const subscriptionCredits = Number(user.subscription_credits || 0);
    const totalCredits = permanentCredits + subscriptionCredits;

    return {
      userId: user.id,
      userRole: user.role,
      credits: totalCredits,
      permanentCredits,
      subscriptionCredits,
      freeQuota: totalCredits,
      downloadQuota: Number(user.download_quota || 0),
      memberType: user.member_type || 'free',
      nickname: user.nickname || '',
      email: user.email || '',
      session,
    };
  } catch {
    return { ...GUEST_AUTH };
  }
}
