import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { CREDIT_RULES, validateCorporateEmail } from '../lib/credit-rules';

export interface ReportContact {
  id: number | string;
  email: string;
  company_name: string;
  contact_name: string;
  job_title: string;
  phone: string;
  fax: string;
  address: string;
  country: string;
  industry: string;
  products: string;
  website_domain: string;
  verify_status: 'unverified' | 'valid' | 'invalid' | 'catch_all' | string;
  last_verified_at: string | null;
  gender?: string;
  birthday?: string;
  department?: string;
  social_linkedin?: string;
  social_whatsapp?: string;
  social_wechat?: string;
  notes?: string;
}

interface ReportContactsModalProps {
  isOpen: boolean;
  onClose: () => void;
  reportId?: string;
  companyName: string;
  websiteDomain: string;
  contacts: ReportContact[];
  totalCount?: number;
  isUnlocked?: boolean;
  unlockCost?: number;
  userId?: string | null;
  userRole?: string;
  userCredits?: number;
  initialTab?: 'list' | 'contribute';
  onUnlocked?: (payload: { contacts: ReportContact[]; remainingCredits: number; count: number }) => void;
  onRequireAuth?: () => void;
}

export default function ReportContactsModal({
  isOpen,
  onClose,
  reportId,
  companyName,
  websiteDomain,
  contacts: initialContacts,
  totalCount,
  isUnlocked = true,
  unlockCost = CREDIT_RULES.CONTACT_UNLOCK_COST,
  userId,
  userRole,
  userCredits,
  initialTab = 'list',
  onUnlocked,
  onRequireAuth,
}: ReportContactsModalProps) {
  const [mounted, setMounted] = useState(false);
  const [activeTab, setActiveTab] = useState<'list' | 'contribute'>(initialTab);
  const [contacts, setContacts] = useState<ReportContact[]>(initialContacts);
  const [unlockedState, setUnlockedState] = useState<boolean>(isUnlocked);
  const [isUnlocking, setIsUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [verifyingEmail, setVerifyingEmail] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');

  // UGC 补充联系人表单状态
  const [contactName, setContactName] = useState('');
  const [email, setEmail] = useState('');
  const [jobTitle, setJobTitle] = useState('');
  const [department, setDepartment] = useState('');
  const [phone, setPhone] = useState('');
  const [socialWhatsapp, setSocialWhatsapp] = useState('');
  const [socialWechat, setSocialWechat] = useState('');
  const [socialLinkedin, setSocialLinkedin] = useState('');
  const [notes, setNotes] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitSuccess, setSubmitSuccess] = useState<string | null>(null);

  const count = totalCount !== undefined ? totalCount : contacts.length;

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    setContacts(initialContacts);
  }, [initialContacts]);

  useEffect(() => {
    setUnlockedState(isUnlocked);
  }, [isUnlocked]);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      setUnlockError(null);
      setSubmitError(null);
      setSubmitSuccess(null);
    }
  }, [isOpen, initialTab]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    if (isOpen) {
      window.addEventListener('keydown', handleKeyDown);
      document.body.style.overflow = 'hidden';
    }
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = 'unset';
    };
  }, [isOpen, onClose]);

  if (!isOpen || !mounted) return null;

  const copyToClipboard = (text: string, key: string) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const handleUnlockContacts = async () => {
    if (!userId) {
      onRequireAuth?.();
      return;
    }
    if (!reportId || isUnlocking) return;

    setIsUnlocking(true);
    setUnlockError(null);

    try {
      const res = await fetch(`/api/reports/${reportId}/unlock-contacts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setUnlockError(data.error || '解锁失败，请稍后重试');
        return;
      }

      setContacts(data.contacts || []);
      setUnlockedState(true);
      onUnlocked?.({
        contacts: data.contacts || [],
        remainingCredits: data.remainingCredits,
        count: data.count ?? (data.contacts || []).length,
      });
    } catch {
      setUnlockError('网络连接失败，请稍后重试');
    } finally {
      setIsUnlocking(false);
    }
  };

  const handleVerify = async (contact: ReportContact) => {
    if (verifyingEmail) return;
    setVerifyingEmail(contact.email);

    try {
      const res = await fetch('/api/contacts/verify-single', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: contact.email, contactId: contact.id }),
      });
      const data = await res.json();
      if (data.success && data.status) {
        setContacts(prev =>
          prev.map(c =>
            c.email === contact.email
              ? { ...c, verify_status: data.status, last_verified_at: data.verifiedAt || new Date().toISOString() }
              : c
          )
        );
      } else {
        alert(data.reason || '验证失败，请稍后重试');
      }
    } catch {
      alert('连接验证服务器失败');
    } finally {
      setVerifyingEmail(null);
    }
  };

  const handleContributeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    setSubmitSuccess(null);

    if (!userId) {
      onRequireAuth?.();
      return;
    }
    if (!reportId) {
      setSubmitError('当前页面暂不支持提交联系人');
      return;
    }
    if (!contactName.trim()) {
      setSubmitError('请填写联系人姓名');
      return;
    }

    const emailCheck = validateCorporateEmail(email);
    if (!emailCheck.valid) {
      setSubmitError(emailCheck.reason || '请填写有效的企业官方邮箱');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch('/api/contacts/contribute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reportId,
          contactName: contactName.trim(),
          email: email.trim(),
          jobTitle: jobTitle.trim(),
          department: department.trim(),
          phone: phone.trim(),
          socialWhatsapp: socialWhatsapp.trim(),
          socialWechat: socialWechat.trim(),
          socialLinkedin: socialLinkedin.trim(),
          notes: notes.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setSubmitError(data.error || '提交失败，请检查填写内容');
        return;
      }

      setSubmitSuccess(
        data.message || `提交成功！管理员验证通过后将自动发放 +${CREDIT_RULES.CONTACT_CONTRIBUTION_REWARD} Credits。`
      );
      setContactName('');
      setEmail('');
      setJobTitle('');
      setDepartment('');
      setPhone('');
      setSocialWhatsapp('');
      setSocialWechat('');
      setSocialLinkedin('');
      setNotes('');
    } catch {
      setSubmitError('网络请求失败，请稍后重试');
    } finally {
      setIsSubmitting(false);
    }
  };

  const filteredContacts = contacts.filter(c => {
    if (!searchTerm) return true;
    const term = searchTerm.toLowerCase();
    return (
      c.contact_name?.toLowerCase().includes(term) ||
      c.email?.toLowerCase().includes(term) ||
      c.phone?.includes(term) ||
      c.social_wechat?.toLowerCase().includes(term) ||
      c.social_whatsapp?.toLowerCase().includes(term) ||
      c.company_name?.toLowerCase().includes(term)
    );
  });

  const getVerifyBadge = (status: string, targetEmail: string) => {
    if (verifyingEmail === targetEmail) {
      return (
        <span style={{
          background: 'rgba(59, 130, 246, 0.1)',
          color: '#2563eb',
          border: '1px solid rgba(59, 130, 246, 0.3)',
          padding: '2px 8px',
          borderRadius: '6px',
          fontSize: '0.75rem',
          display: 'inline-flex',
          alignItems: 'center',
          gap: '4px',
          fontWeight: 500,
        }}>
          校验中...
        </span>
      );
    }

    if (status === 'valid') {
      return (
        <span style={{
          background: 'rgba(34, 197, 94, 0.1)',
          color: '#16a34a',
          border: '1px solid rgba(34, 197, 94, 0.3)',
          padding: '2px 8px',
          borderRadius: '6px',
          fontSize: '0.75rem',
          fontWeight: 500,
        }}>
          ✓ 有效邮箱
        </span>
      );
    }

    if (status === 'invalid') {
      return (
        <span style={{
          background: 'rgba(239, 68, 68, 0.1)',
          color: '#dc2626',
          border: '1px solid rgba(239, 68, 68, 0.3)',
          padding: '2px 8px',
          borderRadius: '6px',
          fontSize: '0.75rem',
          fontWeight: 500,
        }}>
          ✕ 退信/无效
        </span>
      );
    }

    return (
      <span style={{
        background: 'rgba(100, 116, 139, 0.1)',
        color: '#64748b',
        border: '1px solid rgba(100, 116, 139, 0.2)',
        padding: '2px 8px',
        borderRadius: '6px',
        fontSize: '0.75rem',
        fontWeight: 500,
      }}>
        未验证
      </span>
    );
  };

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '9px 12px',
    borderRadius: '10px',
    border: '1px solid #cbd5e1',
    fontSize: '0.86rem',
    color: '#0f172a',
    background: '#ffffff',
    outline: 'none',
    boxSizing: 'border-box',
  };

  const labelStyle: React.CSSProperties = {
    display: 'block',
    fontSize: '0.78rem',
    fontWeight: 600,
    color: '#334155',
    marginBottom: '5px',
  };

  return createPortal(
    <div
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.55)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
        zIndex: 99990,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px',
      }}
      onClick={onClose}
    >
      <div
        style={{
          background: '#ffffff',
          width: '100%',
          maxWidth: '780px',
          maxHeight: '88vh',
          borderRadius: '20px',
          boxShadow: '0 25px 65px -12px rgba(0, 0, 0, 0.25)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          border: '1px solid rgba(15, 23, 42, 0.08)',
        }}
        onClick={e => e.stopPropagation()}
      >
        {/* 头部 */}
        <div style={{
          padding: '22px 28px 14px 28px',
          borderBottom: '1px solid #f1f5f9',
          background: 'linear-gradient(to right, #f8fafc, #ffffff)',
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '16px' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <h3 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 700, color: '#0f172a' }}>
                  {companyName || '企业采购联系人'}
                </h3>
                {websiteDomain && (
                  <span style={{
                    background: 'rgba(255, 100, 30, 0.1)',
                    color: '#ff641e',
                    padding: '2px 10px',
                    borderRadius: '9999px',
                    fontSize: '0.75rem',
                    fontWeight: 600,
                  }}>
                    🌐 {websiteDomain}
                  </span>
                )}
              </div>
              <p style={{ margin: '6px 0 0 0', fontSize: '0.82rem', color: '#64748b' }}>
                已收录 <b style={{ color: '#0f172a' }}>{count}</b> 位潜在采购决策人 · 补充真实企业联系人审核通过即奖 <b style={{ color: '#ff641e' }}>+{CREDIT_RULES.CONTACT_CONTRIBUTION_REWARD} Credits</b>
              </p>
            </div>

            <button
              onClick={onClose}
              style={{
                background: '#f1f5f9',
                border: 'none',
                width: '32px',
                height: '32px',
                borderRadius: '50%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                color: '#64748b',
                fontSize: '1rem',
                flexShrink: 0,
              }}
            >
              ✕
            </button>
          </div>

          {/* 顶部 Tab 切换 */}
          <div style={{ display: 'flex', gap: '8px', marginTop: '14px' }}>
            <button
              onClick={() => setActiveTab('list')}
              style={{
                padding: '7px 14px',
                borderRadius: '10px',
                border: activeTab === 'list' ? '1px solid #2563eb' : '1px solid #e2e8f0',
                background: activeTab === 'list' ? 'rgba(37, 99, 235, 0.08)' : '#ffffff',
                color: activeTab === 'list' ? '#2563eb' : '#475569',
                fontSize: '0.82rem',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              👥 采购联系人 ({count})
            </button>
            {reportId && (
              <button
                onClick={() => setActiveTab('contribute')}
                style={{
                  padding: '7px 14px',
                  borderRadius: '10px',
                  border: activeTab === 'contribute' ? '1px solid #ff641e' : '1px solid #e2e8f0',
                  background: activeTab === 'contribute' ? 'rgba(255, 100, 30, 0.1)' : '#ffffff',
                  color: activeTab === 'contribute' ? '#ea580c' : '#475569',
                  fontSize: '0.82rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                + 补充联系人赚 {CREDIT_RULES.CONTACT_CONTRIBUTION_REWARD} Credits
              </button>
            )}
          </div>
        </div>

        {/* 主内容区 */}
        {activeTab === 'list' ? (
          <>
            {unlockedState && contacts.length > 0 && (
              <div style={{ padding: '12px 28px', background: '#ffffff', borderBottom: '1px solid #f1f5f9' }}>
                <input
                  type="text"
                  placeholder="搜索联系人姓名、邮箱、电话、微信号或职位..."
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '9px 14px',
                    borderRadius: '10px',
                    border: '1px solid #e2e8f0',
                    fontSize: '0.85rem',
                    outline: 'none',
                    background: '#f8fafc',
                    boxSizing: 'border-box',
                  }}
                />
              </div>
            )}

            <div style={{
              flex: 1,
              overflowY: 'auto',
              padding: '20px 28px',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px',
              background: '#fcfcfd',
            }}>
              {count === 0 ? (
                <div style={{ textAlign: 'center', padding: '42px 20px', color: '#64748b' }}>
                  <div style={{ fontSize: '2rem', marginBottom: '10px' }}>📭</div>
                  <div style={{ fontSize: '0.96rem', fontWeight: 600, color: '#0f172a', marginBottom: '6px' }}>
                    该客户暂未收录采购联系人
                  </div>
                  <p style={{ fontSize: '0.84rem', margin: '0 0 18px 0' }}>
                    如果你掌握该公司的采购决策人联系方式，欢迎补充！管理员审核通过即可获赠 <b style={{ color: '#ff641e' }}>+{CREDIT_RULES.CONTACT_CONTRIBUTION_REWARD} Credits</b>。
                  </p>
                  {reportId && (
                    <button
                      onClick={() => setActiveTab('contribute')}
                      style={{
                        background: 'linear-gradient(135deg, #ff641e, #ea580c)',
                        color: '#ffffff',
                        border: 'none',
                        borderRadius: '10px',
                        padding: '10px 20px',
                        fontSize: '0.88rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      立即补充联系人赚 +{CREDIT_RULES.CONTACT_CONTRIBUTION_REWARD} Credits →
                    </button>
                  )}
                </div>
              ) : !unlockedState ? (
                /* 未解锁锁定态：严格按单客户打包消耗 5 Credits 解锁，复看永久免费 */
                <div style={{
                  background: '#ffffff',
                  border: '1px solid #e2e8f0',
                  borderRadius: '16px',
                  padding: '32px 26px',
                  textAlign: 'center',
                  boxShadow: '0 6px 24px rgba(15, 23, 42, 0.04)',
                }}>
                  <div style={{
                    width: '52px',
                    height: '52px',
                    borderRadius: '14px',
                    background: 'rgba(37, 99, 235, 0.1)',
                    color: '#2563eb',
                    fontSize: '1.5rem',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    margin: '0 auto 14px auto',
                  }}>
                    🔐
                  </div>
                  <h4 style={{ margin: '0 0 8px 0', fontSize: '1.1rem', fontWeight: 700, color: '#0f172a' }}>
                    已为 {companyName || '该企业'} 匹配到 {count} 位采购联系人
                  </h4>
                  <p style={{ margin: '0 auto 18px auto', maxWidth: '460px', fontSize: '0.85rem', color: '#64748b', lineHeight: 1.6 }}>
                    一次性消耗 <b style={{ color: '#ff641e' }}>{unlockCost} Credits</b> 即可解锁该企业全部 <b>{count}</b> 位联系人的企业邮箱、电话、WhatsApp、微信与 LinkedIn 信息，解锁后该账号永久免费重复查看。
                  </p>

                  {userId && typeof userCredits === 'number' && userRole !== 'admin' && (
                    <div style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: '16px' }}>
                      当前可用余额：<b style={{ color: userCredits >= unlockCost ? '#16a34a' : '#dc2626' }}>⚡ {userCredits} Credits</b>
                    </div>
                  )}

                  {unlockError && (
                    <div style={{
                      background: 'rgba(239, 68, 68, 0.08)',
                      border: '1px solid rgba(239, 68, 68, 0.25)',
                      color: '#dc2626',
                      fontSize: '0.82rem',
                      padding: '10px 14px',
                      borderRadius: '10px',
                      marginBottom: '16px',
                    }}>
                      {unlockError}
                    </div>
                  )}

                  <button
                    onClick={handleUnlockContacts}
                    disabled={isUnlocking}
                    style={{
                      background: 'linear-gradient(135deg, #2563eb, #1d4ed8)',
                      color: '#ffffff',
                      border: 'none',
                      borderRadius: '12px',
                      padding: '12px 26px',
                      fontSize: '0.92rem',
                      fontWeight: 600,
                      cursor: isUnlocking ? 'wait' : 'pointer',
                      boxShadow: '0 6px 18px rgba(37, 99, 235, 0.25)',
                      opacity: isUnlocking ? 0.75 : 1,
                    }}
                  >
                    {!userId
                      ? '请先登录后解锁联系人'
                      : isUnlocking
                        ? '正在解锁中...'
                        : userRole === 'admin'
                          ? '管理员免扣查看全部联系人'
                          : `消耗 ${unlockCost} Credits 解锁全部 ${count} 位联系人`}
                  </button>
                </div>
              ) : filteredContacts.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '40px 0', color: '#94a3b8', fontSize: '0.9rem' }}>
                  未找到匹配的联系人记录
                </div>
              ) : (
                filteredContacts.map((c, idx) => (
                  <div
                    key={c.id || c.email || idx}
                    style={{
                      background: '#ffffff',
                      border: '1px solid #e2e8f0',
                      borderRadius: '14px',
                      padding: '18px 20px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '12px',
                      boxShadow: '0 2px 6px rgba(15, 23, 42, 0.02)',
                    }}
                  >
                    {/* 第一行: 姓名与公司 */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                        <div style={{
                          width: '40px',
                          height: '40px',
                          borderRadius: '10px',
                          background: 'linear-gradient(135deg, #ff8533, #ff641e)',
                          color: '#ffffff',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontWeight: 700,
                          fontSize: '1rem',
                          flexShrink: 0,
                        }}>
                          {(c.contact_name || c.email || '?').charAt(0).toUpperCase()}
                        </div>
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <span style={{ fontWeight: 600, fontSize: '1rem', color: '#0f172a' }}>
                              {c.contact_name || '采购部门负责人'}
                            </span>
                            {c.job_title && (
                              <span style={{
                                fontSize: '0.75rem',
                                color: '#475569',
                                background: '#f1f5f9',
                                padding: '2px 8px',
                                borderRadius: '6px',
                              }}>
                                {c.job_title}
                              </span>
                            )}
                            {c.department && (
                              <span style={{
                                fontSize: '0.75rem',
                                color: '#64748b',
                                background: '#f8fafc',
                                border: '1px solid #e2e8f0',
                                padding: '1px 7px',
                                borderRadius: '6px',
                              }}>
                                {c.department}
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: '0.8rem', color: '#64748b', marginTop: '2px' }}>
                            {c.company_name}{c.country ? ` · ${c.country}` : ''}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* 联系方式网格 */}
                    <div style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))',
                      gap: '10px',
                      background: '#f8fafc',
                      padding: '12px 14px',
                      borderRadius: '10px',
                      alignItems: 'center',
                    }}>
                      {/* 邮箱 */}
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                          <span style={{ fontSize: '0.85rem' }}>✉️</span>
                          <span style={{ fontSize: '0.85rem', fontWeight: 500, color: '#0f172a', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {c.email}
                          </span>
                        </div>
                        <button
                          onClick={() => copyToClipboard(c.email, `email_${c.email}`)}
                          style={{ background: 'transparent', border: 'none', cursor: 'pointer', padding: '4px', color: copiedKey === `email_${c.email}` ? '#16a34a' : '#64748b', fontSize: '0.75rem' }}
                        >
                          {copiedKey === `email_${c.email}` ? '已复制' : '复制'}
                        </button>
                      </div>

                      {/* 电话 */}
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                          <span style={{ fontSize: '0.85rem' }}>📞</span>
                          <span style={{ fontSize: '0.85rem', color: c.phone ? '#0f172a' : '#94a3b8', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {c.phone || '未留电话'}
                          </span>
                        </div>
                        {c.phone && (
                          <button
                            onClick={() => copyToClipboard(c.phone, `phone_${c.email}`)}
                            style={{ background: 'transparent', border: 'none', cursor: 'pointer', padding: '4px', color: copiedKey === `phone_${c.email}` ? '#16a34a' : '#64748b', fontSize: '0.75rem' }}
                          >
                            {copiedKey === `phone_${c.email}` ? '已复制' : '复制'}
                          </button>
                        )}
                      </div>

                      {/* WhatsApp */}
                      {c.social_whatsapp && (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                            <span style={{ fontSize: '0.85rem' }}>💬</span>
                            <span style={{ fontSize: '0.83rem', color: '#0f172a', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              WhatsApp: {c.social_whatsapp}
                            </span>
                          </div>
                          <button
                            onClick={() => copyToClipboard(c.social_whatsapp!, `wa_${c.email}`)}
                            style={{ background: 'transparent', border: 'none', cursor: 'pointer', padding: '4px', color: copiedKey === `wa_${c.email}` ? '#16a34a' : '#64748b', fontSize: '0.75rem' }}
                          >
                            {copiedKey === `wa_${c.email}` ? '已复制' : '复制'}
                          </button>
                        </div>
                      )}

                      {/* 微信 */}
                      {c.social_wechat && (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                            <span style={{ fontSize: '0.85rem' }}>🟢</span>
                            <span style={{ fontSize: '0.83rem', color: '#0f172a', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              微信: {c.social_wechat}
                            </span>
                          </div>
                          <button
                            onClick={() => copyToClipboard(c.social_wechat!, `wx_${c.email}`)}
                            style={{ background: 'transparent', border: 'none', cursor: 'pointer', padding: '4px', color: copiedKey === `wx_${c.email}` ? '#16a34a' : '#64748b', fontSize: '0.75rem' }}
                          >
                            {copiedKey === `wx_${c.email}` ? '已复制' : '复制'}
                          </button>
                        </div>
                      )}

                      {/* LinkedIn */}
                      {c.social_linkedin && (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                            <span style={{ fontSize: '0.85rem' }}>🔗</span>
                            <a
                              href={c.social_linkedin.startsWith('http') ? c.social_linkedin : `https://${c.social_linkedin}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              style={{ fontSize: '0.83rem', color: '#2563eb', textDecoration: 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                            >
                              LinkedIn 主页 ↗
                            </a>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* 验证操作与状态栏 */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: '4px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        {getVerifyBadge(c.verify_status, c.email)}
                        {c.last_verified_at && (
                          <span style={{ fontSize: '0.7rem', color: '#94a3b8' }}>
                            验证于 {new Date(c.last_verified_at).toLocaleDateString()}
                          </span>
                        )}
                      </div>

                      {c.verify_status !== 'valid' && (
                        <button
                          onClick={() => handleVerify(c)}
                          disabled={verifyingEmail === c.email}
                          style={{
                            background: '#ffffff',
                            border: '1px solid #cbd5e1',
                            borderRadius: '8px',
                            padding: '4px 10px',
                            fontSize: '0.75rem',
                            color: '#334155',
                            cursor: verifyingEmail === c.email ? 'wait' : 'pointer',
                            fontWeight: 500,
                          }}
                        >
                          {verifyingEmail === c.email ? '握手探测中...' : '点击验证邮箱'}
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        ) : (
          /* Tab 2: UGC 补充联系人表单 */
          <form
            onSubmit={handleContributeSubmit}
            style={{
              flex: 1,
              overflowY: 'auto',
              padding: '22px 28px',
              background: '#fcfcfd',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px',
            }}
          >
            <div style={{
              background: 'rgba(255, 100, 30, 0.06)',
              border: '1px solid rgba(255, 100, 30, 0.2)',
              borderRadius: '12px',
              padding: '12px 16px',
              fontSize: '0.82rem',
              color: '#7c2d12',
              lineHeight: 1.6,
            }}>
              <b>🎁 众包共享奖励规则：</b>向 <b>{companyName || '该客户'}</b> 补充真实有效的采购联系人，待管理员验证通过后将自动发放 <b style={{ color: '#ea580c' }}>+{CREDIT_RULES.CONTACT_CONTRIBUTION_REWARD} Credits</b>（可不断累计，不设上限）。仅支持企业官方邮箱，不支持 Gmail / QQ / 163 等公共免费邮箱。
            </div>

            {submitError && (
              <div style={{
                background: 'rgba(239, 68, 68, 0.08)',
                border: '1px solid rgba(239, 68, 68, 0.25)',
                color: '#dc2626',
                fontSize: '0.82rem',
                padding: '10px 14px',
                borderRadius: '10px',
              }}>
                ⚠️ {submitError}
              </div>
            )}

            {submitSuccess && (
              <div style={{
                background: 'rgba(34, 197, 94, 0.08)',
                border: '1px solid rgba(34, 197, 94, 0.25)',
                color: '#15803d',
                fontSize: '0.84rem',
                padding: '12px 14px',
                borderRadius: '10px',
              }}>
                ✅ {submitSuccess}
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '14px' }}>
              <div>
                <label style={labelStyle}>
                  联系人姓名 <span style={{ color: '#dc2626' }}>*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="例如：John Miller"
                  value={contactName}
                  onChange={e => setContactName(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div>
                <label style={labelStyle}>
                  企业官方邮箱 <span style={{ color: '#dc2626' }}>*</span>
                </label>
                <input
                  type="email"
                  required
                  placeholder={websiteDomain ? `例如：buyer@${websiteDomain}` : '例如：buyer@company.com'}
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div>
                <label style={labelStyle}>职位（选填）</label>
                <input
                  type="text"
                  placeholder="例如：Purchasing Manager / Category Buyer"
                  value={jobTitle}
                  onChange={e => setJobTitle(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div>
                <label style={labelStyle}>部门（选填）</label>
                <input
                  type="text"
                  placeholder="例如：Global Sourcing"
                  value={department}
                  onChange={e => setDepartment(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div>
                <label style={labelStyle}>电话（选填）</label>
                <input
                  type="text"
                  placeholder="例如：+1-555-0199"
                  value={phone}
                  onChange={e => setPhone(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div>
                <label style={labelStyle}>WhatsApp（选填）</label>
                <input
                  type="text"
                  placeholder="例如：+15550199"
                  value={socialWhatsapp}
                  onChange={e => setSocialWhatsapp(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div>
                <label style={labelStyle}>微信（选填）</label>
                <input
                  type="text"
                  placeholder="微信号"
                  value={socialWechat}
                  onChange={e => setSocialWechat(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div>
                <label style={labelStyle}>LinkedIn（选填）</label>
                <input
                  type="text"
                  placeholder="https://www.linkedin.com/in/..."
                  value={socialLinkedin}
                  onChange={e => setSocialLinkedin(e.target.value)}
                  style={inputStyle}
                />
              </div>
            </div>

            <div>
              <label style={labelStyle}>备注说明（选填）</label>
              <textarea
                rows={2}
                placeholder="例如：负责照明品类采购、展会名片来源等..."
                value={notes}
                onChange={e => setNotes(e.target.value)}
                style={{ ...inputStyle, resize: 'vertical', fontFamily: 'inherit' }}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '4px' }}>
              <button
                type="button"
                onClick={() => setActiveTab('list')}
                style={{
                  background: '#f1f5f9',
                  color: '#475569',
                  border: 'none',
                  borderRadius: '10px',
                  padding: '10px 18px',
                  fontSize: '0.86rem',
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                返回列表
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                style={{
                  background: 'linear-gradient(135deg, #ff641e, #ea580c)',
                  color: '#ffffff',
                  border: 'none',
                  borderRadius: '10px',
                  padding: '10px 22px',
                  fontSize: '0.88rem',
                  fontWeight: 600,
                  cursor: isSubmitting ? 'wait' : 'pointer',
                  opacity: isSubmitting ? 0.7 : 1,
                }}
              >
                {!userId ? '登录后提交' : isSubmitting ? '提交中...' : `提交审核（通过奖 +${CREDIT_RULES.CONTACT_CONTRIBUTION_REWARD} Credits）`}
              </button>
            </div>
          </form>
        )}

        {/* 底部栏 */}
        <div style={{
          padding: '12px 28px',
          background: '#f8fafc',
          borderTop: '1px solid #f1f5f9',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontSize: '0.75rem',
          color: '#64748b',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span>🛡️</span>
            <span>企业采购邮箱均支持单点活性验证，解锁后永久免费复看。</span>
          </div>
          <button
            onClick={onClose}
            style={{
              background: '#0f172a',
              color: '#ffffff',
              border: 'none',
              padding: '6px 14px',
              borderRadius: '8px',
              fontSize: '0.75rem',
              cursor: 'pointer',
              fontWeight: 500,
            }}
          >
            关闭
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
