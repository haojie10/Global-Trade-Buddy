import { NextApiRequest, NextApiResponse } from 'next';
import { PoolClient } from 'pg';
import { withDb } from '../../../lib/api-handler';
import { getSession } from '../../../lib/auth';
import { grantCredits } from '../../../lib/credit-service';

async function testRechargeHandler(req: NextApiRequest, res: NextApiResponse, dbClient: PoolClient) {
  // 安全拦截: 仅开发/测试环境允许使用测试充值通道
  if (process.env.NODE_ENV === 'production') {
    return res.status(404).json({ error: 'Not Found' });
  }

  const session = getSession(req);
  if (!session) {
    return res.status(401).json({ error: '未登录，请先登录后操作' });
  }
  const userId = session.userId;

  await dbClient.query('BEGIN');
  try {
    const balance = await grantCredits(dbClient, {
      userId,
      amount: 100,
      txType: 'admin_adjust',
      refId: 'test-recharge',
      description: '测试通道充值 100 Credits',
    });
    await dbClient.query('COMMIT');

    return res.status(200).json({
      success: true,
      message: '充值成功（测试通道已成功发放 100 Credits）！',
      credits: balance.totalCredits,
      newQuota: balance.totalCredits,
    });
  } catch (err: any) {
    await dbClient.query('ROLLBACK');
    if (err.message === '用户不存在') {
      return res.status(404).json({ error: '用户不存在' });
    }
    throw err;
  }
}

export default withDb(testRechargeHandler, {
  methods: ['POST']
});
