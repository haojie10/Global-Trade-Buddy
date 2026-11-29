import { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { getSession } from '../../../lib/auth';
import { CREDIT_RULES, grantCredits } from '../../../lib/credit-service';

// 执行邀请兑换逻辑 (双方各获赠 +100 Credits，包裹在 SQL 事务中)
export async function processInvitation(referrerId: string, inviteeId: string, dbClient: any) {
  if (referrerId === inviteeId) {
    throw new Error('不能邀请自己');
  }

  try {
    await dbClient.query('BEGIN');

    // 1. 校验邀请人与被邀请人是否存在
    const refRes = await dbClient.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [referrerId]);
    const invRes = await dbClient.query('SELECT id, invited_by FROM users WHERE id = $1 FOR UPDATE', [inviteeId]);

    if (refRes.rows.length === 0) {
      throw new Error('邀请人不存在');
    }
    if (invRes.rows.length === 0) {
      throw new Error('被邀请人不存在');
    }

    // 防重绑定校验：如果已经绑定过邀请人，则不重复奖励
    if (invRes.rows[0].invited_by) {
      throw new Error('您已经接受过邀请，无法重复兑换');
    }

    // 2. 绑定被邀请人的推荐人 ID
    await dbClient.query(
      'UPDATE users SET invited_by = $1 WHERE id = $2',
      [referrerId, inviteeId]
    );

    // 3. 统一 Credit 奖励：邀请人与被邀请人双方各获赠 +100 Credits
    const bonus = CREDIT_RULES.INVITE_BONUS;
    await grantCredits(dbClient, {
      userId: referrerId,
      amount: bonus,
      txType: 'invite_bonus',
      refId: inviteeId,
      description: '成功邀请好友注册奖励',
    });

    await grantCredits(dbClient, {
      userId: inviteeId,
      amount: bonus,
      txType: 'invite_bonus',
      refId: referrerId,
      description: '受邀注册额外获赠奖励',
    });

    await dbClient.query('COMMIT');
    return { success: true, rewardCredits: bonus };
  } catch (err: any) {
    await dbClient.query('ROLLBACK');
    throw err;
  }
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const session = getSession(req);
  if (!session) {
    return res.status(401).json({ error: '未登录，请先登录后操作' });
  }
  const inviteeId = session.userId;
  const { referrerId } = req.body;
  if (!referrerId) {
    return res.status(400).json({ error: 'Missing referrerId parameter' });
  }

  const dbClient = await pool.connect();

  try {
    const result = await processInvitation(referrerId, inviteeId, dbClient);
    return res.status(200).json(result);
  } catch (err: any) {
    const safeMsg = process.env.NODE_ENV === 'production' ? '服务器内部错误' : err.message;
    return res.status(400).json({ success: false, error: safeMsg });
  } finally {
    dbClient.release();
  }
}
