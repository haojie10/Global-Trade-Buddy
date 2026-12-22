import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { NextApiRequest, NextApiResponse } from 'next';
import { resolveAgentRole, requireAgentRole, extractAgentToken } from '../lib/agent-auth';

function createMockReq(overrides: Partial<NextApiRequest> = {}): NextApiRequest {
  return {
    headers: {},
    query: {},
    method: 'GET',
    ...overrides,
  } as NextApiRequest;
}

function createMockRes() {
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

describe('agent-auth', () => {
  const origEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env = { ...origEnv };
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    process.env = { ...origEnv };
  });

  it('extracts token from Authorization Bearer, x-agent-key, and x-agent-api-key', () => {
    expect(extractAgentToken(createMockReq({ headers: { authorization: 'Bearer tok_1' } }))).toBe('tok_1');
    expect(extractAgentToken(createMockReq({ headers: { 'x-agent-key': 'tok_2' } }))).toBe('tok_2');
    expect(extractAgentToken(createMockReq({ headers: { 'x-agent-api-key': 'tok_3' } }))).toBe('tok_3');
  });

  it('rejects tokens passed only via URL query parameters', () => {
    vi.stubEnv('NODE_ENV', 'production');
    process.env.AGENT_API_KEY = 'prod_master_secret_123456';
    process.env.CONTRIBUTOR_API_KEY = 'prod_contrib_secret_123456';

    const req = createMockReq({
      query: { apiKey: 'prod_master_secret_123456', agent_key: 'prod_contrib_secret_123456' },
    });
    expect(extractAgentToken(req)).toBeNull();
    expect(resolveAgentRole(req)).toBeNull();
  });

  it('resolves master and contributor roles in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    process.env.AGENT_API_KEY = 'prod_master_secret_123456';
    process.env.CONTRIBUTOR_API_KEY = 'prod_contrib_secret_123456';

    expect(
      resolveAgentRole(createMockReq({ headers: { authorization: 'Bearer prod_master_secret_123456' } }))
    ).toBe('master');
    expect(
      resolveAgentRole(createMockReq({ headers: { 'x-agent-key': 'prod_contrib_secret_123456' } }))
    ).toBe('contributor');
    expect(
      resolveAgentRole(createMockReq({ headers: { authorization: 'Bearer wrong_key' } }))
    ).toBeNull();
  });

  it('fails closed in production when AGENT_API_KEY is missing, insecure default, or equals CONTRIBUTOR_API_KEY', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('NODE_ENV', 'production');

    delete process.env.AGENT_API_KEY;
    expect(
      resolveAgentRole(createMockReq({ headers: { authorization: 'Bearer automation_agent_secret' } }))
    ).toBeNull();

    process.env.AGENT_API_KEY = 'automation_agent_secret';
    expect(
      resolveAgentRole(createMockReq({ headers: { authorization: 'Bearer automation_agent_secret' } }))
    ).toBeNull();

    process.env.AGENT_API_KEY = 'same_key_123456';
    process.env.CONTRIBUTOR_API_KEY = 'same_key_123456';
    expect(
      resolveAgentRole(createMockReq({ headers: { authorization: 'Bearer same_key_123456' } }))
    ).toBeNull();
  });

  it('allows dev fallback key only in non-production environments', () => {
    vi.stubEnv('NODE_ENV', 'test');
    delete process.env.AGENT_API_KEY;
    expect(
      resolveAgentRole(createMockReq({ headers: { authorization: 'Bearer automation_agent_secret' } }))
    ).toBe('master');
  });

  it('requireAgentRole returns 401 for missing/invalid key and 403 for disallowed role', () => {
    vi.stubEnv('NODE_ENV', 'production');
    process.env.AGENT_API_KEY = 'prod_master_secret_123456';
    process.env.CONTRIBUTOR_API_KEY = 'prod_contrib_secret_123456';

    const res401 = createMockRes();
    expect(requireAgentRole(createMockReq(), res401, ['master'])).toBeNull();
    expect(res401.statusCode).toBe(401);

    const res403 = createMockRes();
    const contribReq = createMockReq({ headers: { authorization: 'Bearer prod_contrib_secret_123456' } });
    expect(requireAgentRole(contribReq, res403, ['master'])).toBeNull();
    expect(res403.statusCode).toBe(403);

    const resOk = createMockRes();
    expect(requireAgentRole(contribReq, resOk, ['master', 'contributor'])).toBe('contributor');
    expect(resOk.statusCode).toBe(200);
  });
});
