import React, { useEffect, useState } from 'react';
import AdminLayout from '../../components/admin/AdminLayout';

interface SubmissionItem {
  id: string;
  title: string;
  summary: string | null;
  category: string;
  company_name: string | null;
  submitter: string | null;
  status: 'pending' | 'approved' | 'rejected';
  review_note: string | null;
  reviewed_at: string | null;
  report_id: string | null;
  created_at: string;
}

interface SubmissionDetail extends SubmissionItem {
  content_html: string;
}

interface DuplicateInfo {
  duplicateFound: boolean;
  reportId?: string;
  reportTitle?: string;
  matchedCanonicalName?: string;
  score?: number;
}

export default function AdminSubmissionsPage() {
  const [statusFilter, setStatusFilter] = useState<'pending' | 'approved' | 'rejected' | 'all'>('pending');
  const [submissions, setSubmissions] = useState<SubmissionItem[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({ pending: 0, approved: 0, rejected: 0 });
  const [loading, setLoading] = useState(true);

  const [selectedDetail, setSelectedDetail] = useState<SubmissionDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [dupInfo, setDupInfo] = useState<DuplicateInfo | null>(null);
  const [reviewNote, setReviewNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const fetchList = async (status = statusFilter) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/submissions?status=${status}`);
      if (res.ok) {
        const data = await res.json();
        setSubmissions(data.submissions || []);
        setCounts(data.counts || { pending: 0, approved: 0, rejected: 0 });
      }
    } catch (err) {
      console.error('Fetch submissions error:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchList(statusFilter);
  }, [statusFilter]);

  const handleOpenPreview = async (item: SubmissionItem) => {
    setDetailLoading(true);
    setSelectedDetail(null);
    setDupInfo(null);
    setReviewNote(item.review_note || '');

    try {
      const res = await fetch(`/api/admin/submissions/${item.id}`);
      if (res.ok) {
        const data = await res.json();
        setSelectedDetail(data.submission);
      }

      if (item.category === 'customer' && item.company_name) {
        const dupRes = await fetch('/api/admin/reports/check-duplicate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            category: 'customer',
            companyName: item.company_name,
            title: item.title,
          }),
        });
        if (dupRes.ok) {
          setDupInfo(await dupRes.json());
        }
      }
    } catch (err) {
      console.error('Open preview error:', err);
    } finally {
      setDetailLoading(false);
    }
  };

  const handleReview = async (action: 'approve' | 'reject') => {
    if (!selectedDetail) return;
    if (action === 'approve' && dupInfo?.duplicateFound) {
      const confirmed = confirm(
        `检测到平台已有相似客户报告《${dupInfo.reportTitle}》（匹配实体: ${dupInfo.matchedCanonicalName}）。\n\n确认通过将会按现有合并规则覆盖该企业报告！是否继续？`
      );
      if (!confirmed) return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/admin/submissions/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: selectedDetail.id,
          action,
          reviewNote: reviewNote.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || '操作失败');
        return;
      }
      alert(data.message || '操作成功');
      setSelectedDetail(null);
      fetchList(statusFilter);
    } catch (err) {
      console.error('Review submission error:', err);
      alert('网络异常，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AdminLayout currentPage="submissions">
      <div className="admin-header">
        <div>
          <h1 className="admin-title">📥 投稿审核队列</h1>
          <p className="admin-subtitle">团队成员使用共享投稿 Key 提交的调研报告将进入此队列，审核通过后正式上线</p>
        </div>
      </div>

      <div style={{ display: 'flex', gap: '8px', marginBottom: '16px', flexWrap: 'wrap' }}>
        {([
          { key: 'pending', label: `待审核 (${counts.pending || 0})` },
          { key: 'approved', label: `已通过 (${counts.approved || 0})` },
          { key: 'rejected', label: `已拒绝 (${counts.rejected || 0})` },
          { key: 'all', label: '全部' },
        ] as const).map(tab => (
          <button
            key={tab.key}
            onClick={() => setStatusFilter(tab.key)}
            className={`admin-btn ${statusFilter === tab.key ? 'admin-btn-primary' : 'admin-btn-secondary'}`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="admin-card">
        {loading ? (
          <div style={{ padding: '32px', textAlign: 'center', color: 'var(--admin-text-muted)' }}>加载中...</div>
        ) : submissions.length === 0 ? (
          <div style={{ padding: '32px', textAlign: 'center', color: 'var(--admin-text-muted)' }}>暂无投稿记录</div>
        ) : (
          <table className="admin-table">
            <thead>
              <tr>
                <th>报告标题</th>
                <th>企业/主体</th>
                <th>分类</th>
                <th>投稿人</th>
                <th>提交时间</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {submissions.map(item => (
                <tr key={item.id}>
                  <td style={{ fontWeight: 500 }}>{item.title}</td>
                  <td>{item.company_name || '-'}</td>
                  <td>{item.category}</td>
                  <td>{item.submitter || '匿名'}</td>
                  <td>{new Date(item.created_at).toLocaleString('zh-CN')}</td>
                  <td>
                    <span
                      style={{
                        padding: '2px 8px',
                        borderRadius: '999px',
                        fontSize: '12px',
                        background:
                          item.status === 'pending'
                            ? '#fef3c7'
                            : item.status === 'approved'
                            ? '#dcfce7'
                            : '#fee2e2',
                        color:
                          item.status === 'pending'
                            ? '#92400e'
                            : item.status === 'approved'
                            ? '#166534'
                            : '#991b1b',
                      }}
                    >
                      {item.status === 'pending' ? '待审核' : item.status === 'approved' ? '已通过' : '已拒绝'}
                    </span>
                  </td>
                  <td>
                    <button
                      onClick={() => handleOpenPreview(item)}
                      className="admin-btn admin-btn-secondary"
                      style={{ padding: '4px 10px', fontSize: '12px' }}
                    >
                      {item.status === 'pending' ? '预览与审核' : '查看详情'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {(detailLoading || selectedDetail) && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.55)',
            zIndex: 1000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
          }}
        >
          <div
            style={{
              background: '#fff',
              borderRadius: '12px',
              width: '92vw',
              maxWidth: '1200px',
              height: '88vh',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                padding: '14px 20px',
                borderBottom: '1px solid #e2e8f0',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
              }}
            >
              <div>
                <h2 style={{ margin: 0, fontSize: '16px', fontWeight: 600 }}>
                  {selectedDetail?.title || '正在加载投稿详情...'}
                </h2>
                {selectedDetail && (
                  <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>
                    企业：{selectedDetail.company_name || '-'} ｜ 投稿人：{selectedDetail.submitter || '匿名'} ｜
                    提交时间：{new Date(selectedDetail.created_at).toLocaleString('zh-CN')}
                  </div>
                )}
              </div>
              <button
                onClick={() => setSelectedDetail(null)}
                className="admin-btn admin-btn-secondary"
              >
                关闭
              </button>
            </div>

            {dupInfo?.duplicateFound && (
              <div
                style={{
                  padding: '10px 20px',
                  background: '#fffbeb',
                  borderBottom: '1px solid #fde68a',
                  color: '#92400e',
                  fontSize: '13px',
                }}
              >
                ⚠️ 查重提醒：平台已收录相似报告《{dupInfo.reportTitle}》（匹配实体：{dupInfo.matchedCanonicalName}，
                相似度 {((dupInfo.score || 0) * 100).toFixed(0)}%）。若点击“审核通过”，将覆盖更新该企业现有报告。
              </div>
            )}

            <div style={{ flex: 1, background: '#f8fafc', overflow: 'hidden' }}>
              {detailLoading ? (
                <div style={{ padding: '40px', textAlign: 'center', color: '#64748b' }}>加载正文中...</div>
              ) : (
                <iframe
                  title="投稿报告安全预览"
                  srcDoc={selectedDetail?.content_html || ''}
                  sandbox="allow-scripts"
                  style={{ width: '100%', height: '100%', border: 'none', background: '#fff' }}
                />
              )}
            </div>

            {selectedDetail && (
              <div
                style={{
                  padding: '14px 20px',
                  borderTop: '1px solid #e2e8f0',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '12px',
                  flexWrap: 'wrap',
                }}
              >
                <input
                  type="text"
                  value={reviewNote}
                  onChange={e => setReviewNote(e.target.value)}
                  disabled={selectedDetail.status !== 'pending'}
                  placeholder="审核备注（可选，例如拒绝原因）"
                  style={{
                    flex: 1,
                    minWidth: '240px',
                    padding: '8px 12px',
                    border: '1px solid #cbd5e1',
                    borderRadius: '6px',
                    fontSize: '13px',
                  }}
                />
                {selectedDetail.status === 'pending' ? (
                  <>
                    <button
                      disabled={submitting}
                      onClick={() => handleReview('reject')}
                      className="admin-btn admin-btn-secondary"
                      style={{ color: '#dc2626', borderColor: '#fecaca' }}
                    >
                      拒绝投稿
                    </button>
                    <button
                      disabled={submitting}
                      onClick={() => handleReview('approve')}
                      className="admin-btn admin-btn-primary"
                    >
                      {submitting ? '处理中...' : '审核通过并上线'}
                    </button>
                  </>
                ) : selectedDetail.report_id ? (
                  <a
                    href={`/reports/${selectedDetail.report_id}`}
                    target="_blank"
                    rel="noreferrer"
                    className="admin-btn admin-btn-primary"
                  >
                    查看已上线报告
                  </a>
                ) : null}
              </div>
            )}
          </div>
        </div>
      )}
    </AdminLayout>
  );
}
