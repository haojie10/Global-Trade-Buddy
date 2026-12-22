import type { NextApiRequest, NextApiResponse } from 'next';
import crypto from 'crypto';

export type AgentRole = 'master' | 'contributor';

const DEV_FALLBACK_MASTER_KEY = 'automation_agent_secret';

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * 仅从 HTTP 请求头提取 Agent Key，拒绝 URL Query 参数以防密钥落入访问日志。
 */
export function extractAgentToken(req: NextApiRequest): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }

  const headerKey = req.headers['x-agent-key'] ?? req.headers['x-agent-api-key'];
  if (typeof headerKey === 'string' && headerKey.trim()) {
    return headerKey.trim();
  }
  if (Array.isArray(headerKey) && headerKey[0]?.trim()) {
    return headerKey[0].trim();
  }

  return null;
}

/**
 * 校验请求中的 Agent Key 并返回对应角色（master / contributor），无效或配置异常时返回 null。
 */
export function resolveAgentRole(req: NextApiRequest): AgentRole | null {
  const isProd = process.env.NODE_ENV === 'production';
  const envMaster = process.env.AGENT_API_KEY?.trim() || '';
  const envContrib = process.env.CONTRIBUTOR_API_KEY?.trim() || '';

  if (isProd) {
    if (!envMaster || envMaster === DEV_FALLBACK_MASTER_KEY) {
      console.error('FATAL: 生产环境 AGENT_API_KEY 未配置或仍为不安全默认值');
      return null;
    }
    if (envContrib && envContrib === envMaster) {
      console.error('FATAL: 生产环境 CONTRIBUTOR_API_KEY 不得与 AGENT_API_KEY 相同');
      return null;
    }
  }

  const token = extractAgentToken(req);
  if (!token) return null;

  const expectedMaster = isProd ? envMaster : (envMaster || DEV_FALLBACK_MASTER_KEY);
  if (expectedMaster && safeEqual(token, expectedMaster)) {
    return 'master';
  }
  if (!isProd && safeEqual(token, DEV_FALLBACK_MASTER_KEY)) {
    return 'master';
  }

  if (envContrib && safeEqual(token, envContrib)) {
    return 'contributor';
  }

  return null;
}

/**
 * 校验 Agent Key 及允许的角色集合；不通过时自动写入 401/403 响应并返回 null。
 */
export function requireAgentRole(
  req: NextApiRequest,
  res: NextApiResponse,
  allowedRoles: AgentRole[]
): AgentRole | null {
  const role = resolveAgentRole(req);
  if (!role) {
    res.status(401).json({ error: 'Unauthorized: Invalid Agent API Key' });
    return null;
  }
  if (!allowedRoles.includes(role)) {
    res.status(403).json({ error: 'Forbidden: 当前密钥无权访问该接口' });
    return null;
  }
  return role;
}
