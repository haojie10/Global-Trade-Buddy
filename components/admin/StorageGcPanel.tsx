import React, { useState, useEffect, useRef, useCallback } from 'react';
import type { GcJobState } from '../../lib/storage-gc';

const POLL_INTERVAL_MS = 1500;

async function parseApiJson(res: Response): Promise<{ ok: boolean; status: number; data: any; rawError?: string }> {
  const text = await res.text();
  try {
    const data = text ? JSON.parse(text) : {};
    return { ok: res.ok, status: res.status, data };
  } catch {
    return {
      ok: false,
      status: res.status,
      data: null,
      rawError: `服务端返回非 JSON 响应 (HTTP ${res.status})，可能发生网关超时或进程重启`,
    };
  }
}

interface StorageGcPanelProps {
  /** 是否在弹窗中渲染（控制按钮撑满宽度与间距） */
  inModal?: boolean;
}

export default function StorageGcPanel({ inModal = false }: StorageGcPanelProps) {
  const [job, setJob] = useState<GcJobState | null>(null);
  const [submittingMode, setSubmittingMode] = useState<'dryRun' | 'delete' | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const pollStatus = useCallback(async () => {
    stopPolling();
    try {
      const res = await fetch('/api/admin/reports/gc', { method: 'GET', cache: 'no-store' });
      const parsed = await parseApiJson(res);
      if (!mountedRef.current) return;

      if (!parsed.ok || !parsed.data?.job) {
        setErrorMsg(parsed.rawError || parsed.data?.error || `查询 GC 状态失败 (HTTP ${parsed.status})`);
        return;
      }

      const nextJob: GcJobState = parsed.data.job;
      setJob(nextJob);
      if (nextJob.status === 'failed' && nextJob.error) {
        setErrorMsg(nextJob.error);
      } else if (nextJob.status === 'completed') {
        setErrorMsg(null);
      }

      if (nextJob.status === 'running') {
        pollTimerRef.current = setTimeout(pollStatus, POLL_INTERVAL_MS);
      }
    } catch (err: any) {
      if (!mountedRef.current) return;
      setErrorMsg(`查询 GC 进度网络异常: ${err?.message || '未知错误'}`);
    }
  }, [stopPolling]);

  useEffect(() => {
    mountedRef.current = true;
    // 挂载时拉取一次状态：若后台已有进行中的 GC 任务则自动续接轮询
    pollStatus();
    return () => {
      mountedRef.current = false;
      stopPolling();
    };
  }, [pollStatus, stopPolling]);

  const handleRunGc = async (dryRun: boolean) => {
    if (!dryRun && !confirm('⚠️ 确定要彻底物理删除 COS 存储桶中的所有未引用孤儿图片吗？此操作不可逆！')) {
      return;
    }

    setErrorMsg(null);
    setSubmittingMode(dryRun ? 'dryRun' : 'delete');
    try {
      const res = await fetch('/api/admin/reports/gc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun }),
      });
      const parsed = await parseApiJson(res);
      if (!mountedRef.current) return;

      if (!parsed.ok) {
        setErrorMsg(parsed.rawError || parsed.data?.error || `GC 启动失败 (HTTP ${parsed.status})`);
        return;
      }

      if (parsed.data?.job) {
        const nextJob: GcJobState = parsed.data.job;
        setJob(nextJob);
        if (nextJob.status === 'running') {
          pollTimerRef.current = setTimeout(pollStatus, POLL_INTERVAL_MS);
        }
      }
    } catch (err: any) {
      if (!mountedRef.current) return;
      setErrorMsg(`请求失败: ${err?.message || '网络异常'}`);
    } finally {
      if (mountedRef.current) {
        setSubmittingMode(null);
      }
    }
  };

  const isRunning = job?.status === 'running';
  const isBusy = isRunning || submittingMode !== null;
  const isScanning = (isRunning && job?.dryRun) || submittingMode === 'dryRun';
  const isDeleting = (isRunning && !job?.dryRun) || submittingMode === 'delete';
  const gcResult = job?.result ?? null;

  return (
    <div>
      <p style={{ fontSize: '0.85rem', color: 'var(--admin-text-secondary)', marginBottom: inModal ? '20px' : '16px', lineHeight: 1.6 }}>
        在数据库侧提取报告、快讯、文章及待审核投稿中的图片引用，比对腾讯云 COS 存储桶 <code>report-images</code> 中的全部文件，异步找出并物理删除无引用的孤儿图片。
      </p>

      <div style={{ display: 'flex', gap: '12px', marginBottom: inModal ? '20px' : '16px' }}>
        <button
          type="button"
          className="admin-btn admin-btn-secondary"
          onClick={() => handleRunGc(true)}
          disabled={isBusy}
          style={inModal ? { flex: 1 } : undefined}
        >
          {isScanning ? '扫描中...' : '🔍 检测孤儿图片 (Dry-Run)'}
        </button>
        <button
          type="button"
          className="admin-btn admin-btn-danger"
          onClick={() => handleRunGc(false)}
          disabled={isBusy}
          style={inModal ? { flex: 1 } : undefined}
        >
          {isDeleting ? '清理中...' : (inModal ? '🗑️ 一键物理清理' : '🗑️ 一键物理清理孤儿图片')}
        </button>
      </div>

      {isRunning && job && (
        <div
          style={{
            background: 'rgba(59, 130, 246, 0.1)',
            border: '1px solid rgba(59, 130, 246, 0.35)',
            borderRadius: '6px',
            padding: '12px 16px',
            marginBottom: '12px',
            fontSize: '0.85rem',
            color: '#93c5fd',
            lineHeight: 1.6,
          }}
        >
          <div style={{ fontWeight: 'bold' }}>
            ⏳ {job.dryRun ? '后台扫描进行中' : '后台清理进行中'}（可安全离开页面，任务不会中断）
          </div>
          <div style={{ marginTop: '4px' }}>{job.progressMessage || '正在执行...'}</div>
        </div>
      )}

      {errorMsg && (
        <div
          style={{
            background: 'rgba(239, 68, 68, 0.12)',
            border: '1px solid rgba(239, 68, 68, 0.4)',
            borderRadius: '6px',
            padding: '12px 16px',
            marginBottom: '12px',
            fontSize: '0.85rem',
            color: '#fca5a5',
          }}
        >
          ❌ {errorMsg}
        </div>
      )}

      {gcResult && !isRunning && (
        <div
          style={{
            background: 'rgba(0,0,0,0.2)',
            border: '1px solid var(--admin-border)',
            borderRadius: '6px',
            padding: '16px',
            fontSize: '0.85rem',
          }}
        >
          <div style={{ fontWeight: 'bold', marginBottom: '10px', color: gcResult.dryRun ? '#60a5fa' : '#34d399' }}>
            {gcResult.dryRun ? '🔍 扫描完成（预览模式）' : '🎉 清理完成！'}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: inModal ? '10px' : '12px', marginBottom: '12px' }}>
            <div style={{ background: 'rgba(255,255,255,0.05)', padding: '10px', borderRadius: '4px', textAlign: 'center' }}>
              <div style={{ color: 'var(--admin-text-secondary)', fontSize: inModal ? '0.7rem' : '0.75rem' }}>Storage 文件总数</div>
              <div style={{ fontSize: inModal ? '1.1rem' : '1.2rem', fontWeight: 'bold' }}>{gcResult.totalStorage.toLocaleString()}</div>
            </div>
            <div style={{ background: 'rgba(255,255,255,0.05)', padding: '10px', borderRadius: '4px', textAlign: 'center' }}>
              <div style={{ color: 'var(--admin-text-secondary)', fontSize: inModal ? '0.7rem' : '0.75rem' }}>数据库有效引用</div>
              <div style={{ fontSize: inModal ? '1.1rem' : '1.2rem', fontWeight: 'bold', color: '#60a5fa' }}>{gcResult.referenced.toLocaleString()}</div>
            </div>
            <div style={{ background: 'rgba(255,255,255,0.05)', padding: '10px', borderRadius: '4px', textAlign: 'center' }}>
              <div style={{ color: 'var(--admin-text-secondary)', fontSize: inModal ? '0.7rem' : '0.75rem' }}>孤儿图片数量</div>
              <div style={{ fontSize: inModal ? '1.1rem' : '1.2rem', fontWeight: 'bold', color: '#f59e0b' }}>{gcResult.orphaned.toLocaleString()}</div>
            </div>
            <div style={{ background: 'rgba(255,255,255,0.05)', padding: '10px', borderRadius: '4px', textAlign: 'center' }}>
              <div style={{ color: 'var(--admin-text-secondary)', fontSize: inModal ? '0.7rem' : '0.75rem' }}>本次实际删除</div>
              <div style={{ fontSize: inModal ? '1.1rem' : '1.2rem', fontWeight: 'bold', color: '#ef4444' }}>{gcResult.deleted.toLocaleString()}</div>
            </div>
          </div>

          {gcResult.errors && gcResult.errors.length > 0 && (
            <div
              style={{
                background: 'rgba(245, 158, 11, 0.12)',
                border: '1px solid rgba(245, 158, 11, 0.35)',
                borderRadius: '4px',
                padding: '8px 12px',
                marginBottom: '10px',
                color: '#fcd34d',
                fontSize: '0.8rem',
              }}
            >
              <div>⚠️ 部分批次删除出现异常：</div>
              <ul style={{ margin: '4px 0 0', paddingLeft: '18px' }}>
                {gcResult.errors.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            </div>
          )}

          {gcResult.orphanedFiles && gcResult.orphanedFiles.length > 0 && (
            <details style={{ marginTop: '8px' }}>
              <summary style={{ cursor: 'pointer', color: 'var(--admin-text-secondary)', fontSize: inModal ? '0.8rem' : undefined }}>
                查看孤儿文件名列表（{gcResult.orphanedFilesTruncated
                  ? `仅展示前 ${gcResult.orphanedFiles.length} 个，共 ${gcResult.orphaned.toLocaleString()} 个`
                  : `${gcResult.orphanedFiles.length} 个`}）
              </summary>
              <ul
                style={{
                  maxHeight: inModal ? '140px' : '150px',
                  overflowY: 'auto',
                  fontSize: '0.75rem',
                  fontFamily: 'monospace',
                  marginTop: '8px',
                  paddingLeft: '20px',
                }}
              >
                {gcResult.orphanedFiles.map((file, idx) => (
                  <li key={idx}>{file}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </div>
  );
}
