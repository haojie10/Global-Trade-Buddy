import { NextApiRequest, NextApiResponse } from 'next';
import { PoolClient } from 'pg';
import { withDb } from '../../../lib/api-handler';
import { getSession } from '../../../lib/auth';
import { localizeReportHtml } from '../../../lib/localize-report-assets';

async function unlockHandler(req: NextApiRequest, res: NextApiResponse, dbClient: PoolClient) {
  const session = getSession(req);
  if (!session) {
    return res.status(401).json({ error: '未登录，请先登录后操作' });
  }
  const userId = session.userId;
  const { reportId } = req.body;

  await dbClient.query('BEGIN');

  try {
    // 专属的一键加载种子 Demo 数据的逻辑（生产环境关闭）
    if (reportId === 'seed-action' && process.env.NODE_ENV !== 'production') {
      const rep1 = await dbClient.query(
        `INSERT INTO reports (title, category, market_region, summary, content_html) 
         VALUES ('美国汽车配件连锁超市 A 公司 360 度调研报告', 'customer', '北美', 'A 公司是全美前三的汽配连锁零售商，本报告详细透析其采购渠道和供应商评级。', '<p>这是全美领先的汽配采购商 A 公司的深度分析，其铝合金轮毂的采购比重在过去两年上涨了15%...</p>') 
         RETURNING id`
      );
      const rep2 = await dbClient.query(
        `INSERT INTO reports (title, category, market_region, summary, content_html) 
         VALUES ('德国工业配件商 B 公司采购及供应链分析', 'customer', '欧盟', 'B 公司主要采购铝合金轮毂与刹车片，其对环保及认证门槛要求较高。', '<p>B 公司对中国铝合金轮毂及机械配件有着高度依赖...</p>') 
         RETURNING id`
      );
      const rep3 = await dbClient.query(
        `INSERT INTO reports (title, category, market_region, summary, content_html) 
         VALUES ('全球铝合金轮毂品类发展趋势与进口买家洞察', 'product', '全球', '深度剖析全球铝合金轮毂的关税、海运影响及各大洲核心买家采购名录。', '<p>本品类报告详细梳理了包括 A 公司、B 公司在内的国际采购大鳄对铝合金轮毂的采购要求...</p>') 
         RETURNING id`
      );

      const id1 = rep1.rows[0].id;
      const id2 = rep2.rows[0].id;
      const id3 = rep3.rows[0].id;

      await dbClient.query(`INSERT INTO relations (report_id_a, report_id_b, relation_key) VALUES ($1, $2, '铝合金轮毂')`, [id1, id3]);
      await dbClient.query(`INSERT INTO relations (report_id_a, report_id_b, relation_key) VALUES ($1, $2, '铝合金轮毂')`, [id2, id3]);
      await dbClient.query(`INSERT INTO unlocks (user_id, report_id) VALUES ($1, $2), ($1, $3), ($1, $4) ON CONFLICT DO NOTHING`, [userId, id1, id2, id3]);
      await dbClient.query(`INSERT INTO favorites (user_id, report_id) VALUES ($1, $2), ($1, $3), ($1, $4) ON CONFLICT DO NOTHING`, [userId, id1, id2, id3]);

      await dbClient.query('COMMIT');
      return res.status(200).json({ success: true });
    }

    // 统一 Credit 规则：在线阅读与解锁报告对登录用户完全免费（0 Credit）
    const reportRes = await dbClient.query(
      'SELECT id, content_html FROM reports WHERE id = $1',
      [reportId]
    );
    if (reportRes.rows.length === 0) {
      await dbClient.query('ROLLBACK');
      return res.status(404).json({ success: false, error: '报告不存在' });
    }

    await dbClient.query(
      'INSERT INTO unlocks (user_id, report_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [userId, reportId]
    );
    await dbClient.query(
      'INSERT INTO favorites (user_id, report_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [userId, reportId]
    );

    await dbClient.query('COMMIT');

    return res.status(200).json({
      success: true,
      creditsCharged: 0,
      content_html: localizeReportHtml(reportRes.rows[0]?.content_html) || '',
    });
  } catch (err) {
    await dbClient.query('ROLLBACK');
    throw err;
  }
}

export default withDb(unlockHandler, {
  methods: ['POST'],
  requiredBody: ['reportId']
});
