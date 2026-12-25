import { NextApiRequest, NextApiResponse } from 'next';
import { requireAdmin } from '../../../../lib/auth';
import { getStorageGcManager } from '../../../../lib/storage-gc';

/**
 * 管理后台 Storage GC 端点（异步后台任务 + 进度轮询，避免 OOM 与 Nginx 60s 网关超时）
 * - GET  /api/admin/reports/gc  查询当前/最近一次 GC 任务进度与结果
 * - POST /api/admin/reports/gc  触发 GC 后台任务，立即返回 202；Body: { dryRun?: boolean }
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const adminSession = requireAdmin(req);
  if (!adminSession) {
    return res.status(403).json({ error: '权限不足，仅管理员可执行此操作' });
  }

  const manager = getStorageGcManager();

  if (req.method === 'GET') {
    return res.status(200).json({
      success: true,
      job: manager.getState(),
    });
  }

  const dryRun: boolean = req.body?.dryRun === true;
  try {
    const { alreadyRunning, state } = manager.startJob(dryRun);
    return res.status(202).json({
      success: true,
      alreadyRunning,
      job: state,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || '启动 COS GC 任务失败' });
  }
}
