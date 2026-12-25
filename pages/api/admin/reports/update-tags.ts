import { NextApiRequest, NextApiResponse } from 'next';
import { PoolClient } from 'pg';
import { withDb } from '../../../../lib/api-handler';
import { requireAdmin } from '../../../../lib/auth';
import { computeRelationsForReport, ReportEntityItem } from '../../../../lib/relation-calculator';

export async function updateReportTagsHandler(req: NextApiRequest, res: NextApiResponse, dbClient: PoolClient) {
  const session = requireAdmin(req);
  if (!session) {
    return res.status(403).json({ error: '权限不足，仅管理员可操作' });
  }

  const { reportId, industry_ids, country_ids } = req.body;

  if (!reportId) {
    return res.status(400).json({ error: 'Missing reportId' });
  }

  await dbClient.query('BEGIN');
  try {
    // 1. 更新行业关联
    if (Array.isArray(industry_ids)) {
      await dbClient.query('DELETE FROM report_industries WHERE report_id = $1', [reportId]);
      for (const indId of industry_ids) {
        if (indId) {
          await dbClient.query(
            'INSERT INTO report_industries (report_id, industry_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
            [reportId, indId]
          );
        }
      }
    }

    // 2. 更新国家关联，同步 reports.market_region 并重算图谱关系连线
    let updatedCountryNames: string[] | null = null;
    if (Array.isArray(country_ids)) {
      await dbClient.query('DELETE FROM report_countries WHERE report_id = $1', [reportId]);
      const validCountryIds = country_ids.filter(Boolean);
      for (const ctyId of validCountryIds) {
        await dbClient.query(
          'INSERT INTO report_countries (report_id, country_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [reportId, ctyId]
        );
      }

      if (validCountryIds.length > 0) {
        const ctyNamesRes = await dbClient.query(
          'SELECT name FROM countries WHERE id = ANY($1::uuid[])',
          [validCountryIds]
        );
        updatedCountryNames = ctyNamesRes.rows.map((r: any) => r.name);
      } else {
        updatedCountryNames = [];
      }

      await dbClient.query(
        'UPDATE reports SET market_region = $1 WHERE id = $2',
        [updatedCountryNames.join(', '), reportId]
      );
    }

    // 3. 若国家标签发生变更，立即按最新具体国家重算该报告与全库的连线
    if (updatedCountryNames !== null) {
      const repRes = await dbClient.query(
        `SELECT r.category, r.market_region, r.primary_entity_id, e.canonical_name AS primary_name
         FROM reports r
         LEFT JOIN entities e ON r.primary_entity_id = e.id
         WHERE r.id = $1`,
        [reportId]
      );

      if (repRes.rows.length > 0) {
        const rep = repRes.rows[0];
        const entsRes = await dbClient.query(
          `SELECT re.entity_id, re.role, e.canonical_name, e.entity_type
           FROM report_entities re
           JOIN entities e ON re.entity_id = e.id
           WHERE re.report_id = $1`,
          [reportId]
        );

        const currentEntMap = new Map<string, ReportEntityItem>();
        for (const row of entsRes.rows) {
          currentEntMap.set(row.entity_id, {
            role: row.role,
            canonical_name: row.canonical_name,
            entity_type: row.entity_type,
          });
        }

        const primaryEntName = rep.primary_name ? rep.primary_name.toLowerCase().trim() : '';
        await computeRelationsForReport(
          reportId,
          rep.category || 'customer',
          rep.market_region || '',
          currentEntMap,
          primaryEntName,
          rep.primary_entity_id,
          dbClient,
          updatedCountryNames
        );
      }
    }

    await dbClient.query('COMMIT');
    return res.status(200).json({ success: true });
  } catch (err) {
    await dbClient.query('ROLLBACK');
    throw err;
  }
}

export default withDb(updateReportTagsHandler, {
  methods: ['POST'],
  requiredBody: ['reportId']
});
