import { describe, it, expect } from 'vitest';
import { encodeSession } from '../lib/auth';
import * as updateTagsModule from '../pages/api/admin/reports/update-tags';

describe('update-tags API - 修改国家标签时同步 market_region 并重算连线', () => {
  it('更新 country_ids 后应同步更新 reports.market_region 并触发 relations 重算', async () => {
    const executedSql: Array<{ sql: string; params: any[] }> = [];

    const mockDbClient = {
      query: async (sql: string, params: any[] = []) => {
        const norm = sql.replace(/\s+/g, ' ').trim();
        executedSql.push({ sql: norm, params });

        if (norm.startsWith('BEGIN') || norm.startsWith('COMMIT') || norm.startsWith('ROLLBACK')) {
          return { rows: [] };
        }
        if (norm.startsWith('DELETE FROM report_industries') || norm.startsWith('INSERT INTO report_industries')) {
          return { rows: [] };
        }
        if (norm.startsWith('DELETE FROM report_countries') || norm.startsWith('INSERT INTO report_countries')) {
          return { rows: [] };
        }
        if (norm.includes('SELECT name FROM countries')) {
          return { rows: [{ name: '德国' }, { name: '奥地利' }] };
        }
        if (norm.startsWith('UPDATE reports SET market_region')) {
          return { rows: [] };
        }
        if (norm.includes('FROM reports r') && norm.includes('WHERE r.id = $1')) {
          return {
            rows: [{
              category: 'customer',
              market_region: '德国, 奥地利',
              primary_entity_id: 'ent-a',
              primary_name: 'Alpha GmbH',
            }],
          };
        }
        if (norm.includes('FROM report_entities re') && norm.includes('WHERE re.report_id = $1')) {
          return {
            rows: [{
              entity_id: 'ent-a',
              role: 'primary',
              canonical_name: 'Alpha GmbH',
              entity_type: 'company',
            }],
          };
        }
        if (norm.startsWith('DELETE FROM relations')) {
          return { rows: [] };
        }
        if (norm.includes('FROM reports r') && norm.includes('WHERE r.id != $1')) {
          return { rows: [] };
        }
        return { rows: [] };
      },
    } as any;

    const handler = (updateTagsModule as any).updateReportTagsHandler;
    expect(typeof handler).toBe('function');

    const req = {
      method: 'POST',
      cookies: {
        gtb_session: encodeSession({ userId: 'admin-1', role: 'admin' }),
      },
      body: {
        reportId: 'rep-1',
        industry_ids: ['ind-1'],
        country_ids: ['cty-de', 'cty-at'],
      },
    } as any;

    let statusCode = 0;
    let body: any = null;
    const res = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(payload: any) {
        body = payload;
        return this;
      },
    } as any;

    await handler(req, res, mockDbClient);

    expect(statusCode).toBe(200);
    expect(body).toEqual({ success: true });

    const updateRegionCall = executedSql.find(c => c.sql.startsWith('UPDATE reports SET market_region'));
    expect(updateRegionCall).toBeDefined();
    expect(updateRegionCall!.params[0]).toBe('德国, 奥地利');

    const deleteRelationsCall = executedSql.find(c => c.sql.startsWith('DELETE FROM relations'));
    expect(deleteRelationsCall).toBeDefined();
  });
});
