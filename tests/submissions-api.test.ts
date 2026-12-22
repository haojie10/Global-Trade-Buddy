import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { NextApiRequest, NextApiResponse } from 'next';
import { encodeSession } from '../lib/auth';

vi.mock('../lib/db', () => ({
  default: {
    connect: vi.fn(),
  },
}));

vi.mock('../lib/report-publisher', async () => {
  const actual = await vi.importActual<typeof import('../lib/report-publisher')>('../lib/report-publisher');
  return {
    ...actual,
    publishReportInTx: vi.fn(),
    runPostPublishSideEffects: vi.fn(),
  };
});

import pool from '../lib/db';
import { publishReportInTx } from '../lib/report-publisher';
import publishHandler from '../pages/api/agent/publish';
import claimHandler from '../pages/api/agent/tasks/claim';
import reviewHandler from '../pages/api/admin/submissions/review';

function createReq(overrides: Partial<NextApiRequest> = {}): NextApiRequest {
  return {
    headers: {},
    query: {},
    cookies: {},
    body: {},
    method: 'POST',
    url: '/api/test',
    ...overrides,
  } as NextApiRequest;
}

function createRes() {
  const res: any = {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(data: any) {
      this.body = data;
      return this;
    },
  };
  return res as NextApiResponse & { statusCode: number; body: any };
}

describe('contributor submissions & permission matrix', () => {
  const origEnv = { ...process.env };
  const mockClient = {
    query: vi.fn(),
    release: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = {
      ...origEnv,
      NODE_ENV: 'production',
      AGENT_API_KEY: 'master_secret_key_for_test',
      CONTRIBUTOR_API_KEY: 'contrib_secret_key_for_test',
      SESSION_SECRET: 'test_session_secret_123456',
    };
    (pool.connect as any).mockResolvedValue(mockClient);
  });

  afterEach(() => {
    process.env = { ...origEnv };
  });

  it('blocks contributor key from claiming tasks (403)', async () => {
    const req = createReq({
      headers: { authorization: 'Bearer contrib_secret_key_for_test' },
      body: { worker_name: 'tester' },
    });
    const res = createRes();
    await claimHandler(req, res);
    expect(res.statusCode).toBe(403);
  });

  it('blocks contributor key from publishing non-report articles (403)', async () => {
    const req = createReq({
      headers: { authorization: 'Bearer contrib_secret_key_for_test' },
      body: { type: 'article', title: '新闻', contentHtml: '<p>hi</p>' },
    });
    const res = createRes();
    await publishHandler(req, res);
    expect(res.statusCode).toBe(403);
  });

  it('queues contributor report into report_submissions (202) and drops target_report_id', async () => {
    mockClient.query
      .mockResolvedValueOnce({ rows: [{ cnt: 0 }] })
      .mockResolvedValueOnce({ rows: [{ id: 'sub-uuid-1' }] });

    const req = createReq({
      headers: { authorization: 'Bearer contrib_secret_key_for_test' },
      body: {
        type: 'report',
        title: 'Acme 战略情报报告',
        target_report_id: 'should-be-dropped',
        submitter: '张三',
        contentHtml: '<html><head><meta name="company_name" content="Acme"></head><body>ok</body></html>',
      },
    });
    const res = createRes();
    await publishHandler(req, res);

    expect(res.statusCode).toBe(202);
    expect(res.body.status).toBe('pending_review');
    expect(res.body.submissionId).toBe('sub-uuid-1');

    const insertCall = mockClient.query.mock.calls[1];
    expect(insertCall[0]).toContain('INSERT INTO report_submissions');
    expect(insertCall[1][3]).toBe('Acme');
    expect(insertCall[1][5]).not.toContain('should-be-dropped');
    expect(insertCall[1][6]).toBe('张三');
  });

  it('returns 429 when pending submissions reach limit', async () => {
    mockClient.query.mockResolvedValueOnce({ rows: [{ cnt: 100 }] });

    const req = createReq({
      headers: { authorization: 'Bearer contrib_secret_key_for_test' },
      body: { type: 'report', title: 'Overflow', contentHtml: '<p>html</p>' },
    });
    const res = createRes();
    await publishHandler(req, res);
    expect(res.statusCode).toBe(429);
  });

  it('forbids non-admin user from reviewing submissions (403)', async () => {
    const userCookie = encodeSession({ userId: 'u1', role: 'user' });
    const req = createReq({
      headers: { cookie: `gtb_session=${userCookie}` },
      body: { id: 'sub-1', action: 'approve' },
    });
    const res = createRes();
    await reviewHandler(req, res);
    expect(res.statusCode).toBe(403);
  });

  it('approving submission publishes report and links report_id', async () => {
    const adminCookie = encodeSession({ userId: 'admin-1', role: 'admin' });
    (publishReportInTx as any).mockResolvedValueOnce({
      id: 'rep-999',
      ignoredCategories: [],
      sideEffects: {
        newReportId: 'rep-999',
        finalCategory: 'customer',
        metaCompetitors: '',
        metaCompanyName: 'Acme',
        primaryEntName: 'acme',
        title: 'Acme 战略情报报告',
        finalMarketRegion: '德国',
        oldContentHtmlForUpdate: null,
        cleanHtml: '<p>ok</p>',
      },
    });

    mockClient.query
      .mockResolvedValueOnce({}) // BEGIN
      .mockResolvedValueOnce({
        rows: [{ id: 'sub-1', title: 'Acme 战略情报报告', summary: 'sum', content_html: '<p>ok</p>', status: 'pending' }],
      })
      .mockResolvedValueOnce({}) // UPDATE report_submissions
      .mockResolvedValueOnce({}); // COMMIT

    const req = createReq({
      headers: { cookie: `gtb_session=${adminCookie}` },
      body: { id: 'sub-1', action: 'approve', reviewNote: 'LGTM' },
    });
    const res = createRes();
    await reviewHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.status).toBe('approved');
    expect(res.body.reportId).toBe('rep-999');
  });

  it('rejecting submission updates status without publishing report', async () => {
    const adminCookie = encodeSession({ userId: 'admin-1', role: 'admin' });
    mockClient.query
      .mockResolvedValueOnce({}) // BEGIN
      .mockResolvedValueOnce({
        rows: [{ id: 'sub-2', title: 'Bad', summary: '', content_html: '<p>bad</p>', status: 'pending' }],
      })
      .mockResolvedValueOnce({}) // UPDATE
      .mockResolvedValueOnce({}); // COMMIT

    const req = createReq({
      headers: { cookie: `gtb_session=${adminCookie}` },
      body: { id: 'sub-2', action: 'reject', reviewNote: '数据不完整' },
    });
    const res = createRes();
    await reviewHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.status).toBe('rejected');
    expect(publishReportInTx).not.toHaveBeenCalled();
  });
});
