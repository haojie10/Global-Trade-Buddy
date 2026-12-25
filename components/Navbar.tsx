import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import MGLogo from './MGLogo';

const ChangePasswordModal = dynamic(() => import('./ChangePasswordModal'), { ssr: false });
const FeedbackModal = dynamic(() => import('./FeedbackModal'), { ssr: false });
const PromotionalBanner = dynamic(() => import('./PromotionalBanner'), { ssr: false });

interface NavbarProps {
  userId?: string | null;
  userRole?: string;
  credits?: number;
  quota?: number;
  downloadQuota?: number;
  memberType?: string;
  nickname?: string;
  userEmail?: string;
  onShowAuthModal?: () => void;
  onShowUploadModal?: () => void;
  dark?: boolean;
  alwaysTransparent?: boolean;
  hidePromotionalBanner?: boolean;
}

export default function Navbar({
  userId,
  userRole,
  credits,
  quota,
  downloadQuota = 0,
  memberType = 'free',
  nickname,
  userEmail,
  onShowAuthModal,
  onShowUploadModal,
  dark = false,
  alwaysTransparent = false,
  hidePromotionalBanner = true
}: NavbarProps) {
  const displayCredits = credits ?? quota ?? 0;
  const [isScrolled, setIsScrolled] = useState(false);
  const [showDropdown, setShowDropdown] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [showFeedbackModal, setShowFeedbackModal] = useState(false);
  const [feedbackModalTab, setFeedbackModalTab] = useState<'custom_report' | 'feedback'>('custom_report');

  const handleOpenCustomReport = () => {
    setFeedbackModalTab('custom_report');
    setShowFeedbackModal(true);
  };

  const handleOpenFeedback = () => {
    setFeedbackModalTab('feedback');
    setShowFeedbackModal(true);
  };

  useEffect(() => {
    const checkMobile = () => {
      setIsMobile(window.innerWidth < 768);
    };
    checkMobile();
    window.addEventListener('resize', checkMobile);
    return () => window.removeEventListener('resize', checkMobile);
  }, []);

  // 监听滚动事件，动态切换背景
  useEffect(() => {
    const handleScroll = () => {
      if (window.scrollY > 10) {
        setIsScrolled(true);
      } else {
        setIsScrolled(false);
      }
    };
    window.addEventListener('scroll', handleScroll);
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch (err) {
      console.error('退出登录失败', err);
    }
    document.cookie = 'user_id=; path=/; max-age=0';
    document.cookie = 'user_role=; path=/; max-age=0';
    document.cookie = 'gtb_session=; path=/; max-age=0';
    window.location.href = '/';
  };

  return (
    <div style={{ 
      position: 'fixed', 
      top: 0, 
      left: 0, 
      right: 0, 
      zIndex: 1000, 
      transition: 'all 0.3s cubic-bezier(0.25, 1, 0.22, 1)',
      background: alwaysTransparent
        ? 'transparent'
        : isScrolled 
          ? (dark ? 'rgba(9, 8, 8, 0.7)' : 'rgba(255, 255, 255, 0.45)') 
          : 'transparent',
      backdropFilter: alwaysTransparent ? 'none' : (isScrolled ? 'blur(15px)' : 'none'),
      WebkitBackdropFilter: alwaysTransparent ? 'none' : (isScrolled ? 'blur(15px)' : 'none'),
      borderBottom: alwaysTransparent
        ? 'none'
        : isScrolled 
          ? (dark ? '1px solid rgba(255, 255, 255, 0.1)' : '1px solid rgba(18, 18, 18, 0.05)') 
          : 'none',
    }}>
      {!hidePromotionalBanner && (
        <PromotionalBanner
          userId={userId}
          onClaim={() => onShowAuthModal?.()}
        />
      )}
      <header style={{
        background: 'transparent',
        padding: isMobile ? '12px 24px' : '16px 40px',
        borderRadius: '0px',
        border: 'none',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        boxShadow: 'none',
        maxWidth: '1400px',
        margin: '0 auto',
        width: '100%'
      }}>
        {/* 左半部分：LOGO与主菜单链接 (PC端) / 仅Logo (移动端) */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '36px' }}>
          <Link href="/" style={{ display: 'flex', alignItems: 'center', gap: '10px', textDecoration: 'none' }}>
            <MGLogo height={isMobile ? 36 : 48} />
          </Link>

          {!isMobile && (
            <nav style={{ display: 'flex', alignItems: 'center', gap: '22px' }}>
              <Link href="/news" prefetch={false} style={{ textDecoration: 'none', color: 'var(--color-text)', fontSize: '1rem', fontWeight: 400, transition: 'color 0.2s' }} className="nav-menu-item">每日资讯</Link>
              <Link href="/wiki" prefetch={false} style={{ textDecoration: 'none', color: 'var(--color-text)', fontSize: '1rem', fontWeight: 400, transition: 'color 0.2s' }} className="nav-menu-item">行业百科</Link>
              <Link href="/reports" prefetch={false} style={{ textDecoration: 'none', color: 'var(--color-text)', fontSize: '1rem', fontWeight: 400, transition: 'color 0.2s' }} className="nav-menu-item">报告大厅</Link>
              <Link href="/my-graph" prefetch={false} style={{ textDecoration: 'none', color: 'var(--color-text)', fontSize: '1rem', fontWeight: 400, transition: 'color 0.2s' }} className="nav-menu-item">个人图谱</Link>
              <button 
                onClick={handleOpenCustomReport} 
                style={{ background: 'transparent', border: 'none', color: 'var(--color-text)', fontSize: '1rem', fontWeight: 400, transition: 'color 0.2s', cursor: 'pointer', padding: 0 }} 
                className="nav-menu-item"
              >
                报告定制
              </button>
              <button 
                onClick={handleOpenFeedback} 
                style={{ background: 'transparent', border: 'none', color: 'var(--color-text)', fontSize: '1rem', fontWeight: 400, transition: 'color 0.2s', cursor: 'pointer', padding: 0 }} 
                className="nav-menu-item"
              >
                问题反馈
              </button>
            </nav>
          )}
        </div>

        {/* 右半部分 */}
        {isMobile ? (
          <button 
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--color-text)',
              fontSize: '1.6rem',
              cursor: 'pointer',
              padding: '10px 14px',
              display: 'flex',
              alignItems: 'center',
              outline: 'none',
              marginRight: '6px',
              borderRadius: '8px'
            }}
          >
            {mobileMenuOpen ? '✕' : '☰'}
          </button>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: '18px', fontSize: '1rem' }}>
            <Link
              href="/guide"
              prefetch={false}
              title="使用指南与视频教程"
              aria-label="使用指南与视频教程"
              style={{
                width: '30px',
                height: '30px',
                borderRadius: '9999px',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                textDecoration: 'none',
                fontSize: '0.88rem',
                fontWeight: 700,
                color: 'var(--color-text)',
                background: dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(18, 18, 18, 0.05)',
                border: dark ? '1px solid rgba(255, 255, 255, 0.14)' : '1px solid rgba(18, 18, 18, 0.1)',
                transition: 'all 0.2s',
              }}
              className="nav-menu-item"
            >
              ?
            </Link>
            {userId ? (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span
                    title="统一 Credits 余额：在线阅读报告免费，下载离线报告 10 Credits，解锁客户联系人 5 Credits"
                    style={{
                      color: 'var(--color-text)',
                      fontWeight: 500,
                      fontSize: '0.9rem',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      padding: '4px 12px',
                      borderRadius: '9999px',
                      background: 'rgba(255, 100, 30, 0.08)',
                      border: '1px solid rgba(255, 100, 30, 0.22)',
                    }}
                  >
                    <b style={{ color: 'var(--color-accent)', fontWeight: 700 }}>{displayCredits}</b>
                    <span style={{ fontSize: '0.8rem', opacity: 0.78 }}>Credits</span>
                  </span>
                </div>

                {/* 已登录用户下拉菜单 (CSS Hover 物理桥接) */}
                <div className="nav-user-dropdown-container">
                  <button 
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: 'var(--color-text)',
                      fontSize: '1rem',
                      cursor: 'pointer',
                      fontWeight: 400,
                      padding: '8px 0',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '4px'
                    }}
                  >
                    {nickname || `${userId.substring(0, 8)}...`}
                    <span style={{ fontSize: '0.6rem', opacity: 0.6 }}>▼</span>
                  </button>

                  <div className="nav-user-dropdown-menu">
                    <div style={{
                      background: dark ? 'rgba(15, 23, 42, 0.98)' : 'rgba(255, 255, 255, 0.98)',
                      backdropFilter: 'blur(25px)',
                      WebkitBackdropFilter: 'blur(25px)',
                      boxShadow: '0 12px 35px rgba(0,0,0,0.22)',
                      border: dark ? '1px solid rgba(255, 255, 255, 0.15)' : '1px solid rgba(18, 18, 18, 0.1)',
                      borderRadius: '12px',
                      padding: '6px',
                      width: '140px',
                      display: 'flex',
                      flexDirection: 'column'
                    }}>
                      {userRole === 'admin' && (
                        <Link 
                          href="/admin"
                          style={{
                            textDecoration: 'none',
                            color: 'var(--color-text)',
                            fontSize: '0.92rem',
                            textAlign: 'left',
                            padding: '9px 14px',
                            borderRadius: '8px',
                            display: 'block',
                            width: '100%',
                            cursor: 'pointer',
                            transition: 'background 0.15s, color 0.15s',
                            boxSizing: 'border-box'
                          }}
                          onMouseOver={(e) => {
                            e.currentTarget.style.background = 'rgba(255, 100, 30, 0.12)';
                            e.currentTarget.style.color = 'var(--color-accent)';
                          }}
                          onMouseOut={(e) => {
                            e.currentTarget.style.background = 'transparent';
                            e.currentTarget.style.color = 'var(--color-text)';
                          }}
                        >
                          管理后台
                        </Link>
                      )}
                      {userRole === 'admin' && onShowUploadModal && (
                        <button 
                          onClick={onShowUploadModal}
                          style={{
                            background: 'transparent',
                            border: 'none',
                            color: 'var(--color-text)',
                            fontSize: '0.92rem',
                            textAlign: 'left',
                            padding: '9px 14px',
                            borderRadius: '8px',
                            width: '100%',
                            cursor: 'pointer',
                            transition: 'background 0.15s, color 0.15s'
                          }}
                          onMouseOver={(e) => {
                            e.currentTarget.style.background = 'rgba(255, 100, 30, 0.12)';
                            e.currentTarget.style.color = 'var(--color-accent)';
                          }}
                          onMouseOut={(e) => {
                            e.currentTarget.style.background = 'transparent';
                            e.currentTarget.style.color = 'var(--color-text)';
                          }}
                        >
                          上传新报告
                        </button>
                      )}
                      <Link
                        href="/guide"
                        prefetch={false}
                        style={{
                          textDecoration: 'none',
                          color: 'var(--color-text)',
                          fontSize: '0.92rem',
                          textAlign: 'left',
                          padding: '9px 14px',
                          borderRadius: '8px',
                          display: 'block',
                          width: '100%',
                          cursor: 'pointer',
                          transition: 'background 0.15s, color 0.15s',
                          boxSizing: 'border-box'
                        }}
                        onMouseOver={(e) => {
                          e.currentTarget.style.background = 'rgba(255, 100, 30, 0.12)';
                          e.currentTarget.style.color = 'var(--color-accent)';
                        }}
                        onMouseOut={(e) => {
                          e.currentTarget.style.background = 'transparent';
                          e.currentTarget.style.color = 'var(--color-text)';
                        }}
                      >
                        使用指南
                      </Link>
                      <button 
                        onClick={() => setShowChangePassword(true)}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: 'var(--color-text)',
                          fontSize: '0.92rem',
                          textAlign: 'left',
                          padding: '9px 14px',
                          borderRadius: '8px',
                          width: '100%',
                          cursor: 'pointer',
                          transition: 'background 0.15s, color 0.15s'
                        }}
                        onMouseOver={(e) => {
                          e.currentTarget.style.background = 'rgba(255, 100, 30, 0.12)';
                          e.currentTarget.style.color = 'var(--color-accent)';
                        }}
                        onMouseOut={(e) => {
                          e.currentTarget.style.background = 'transparent';
                          e.currentTarget.style.color = 'var(--color-text)';
                        }}
                      >
                        修改密码
                      </button>
                      <button 
                        onClick={handleLogout}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: '#ef4444',
                          fontSize: '0.92rem',
                          textAlign: 'left',
                          padding: '9px 14px',
                          borderRadius: '8px',
                          width: '100%',
                          cursor: 'pointer',
                          transition: 'background 0.15s, color 0.15s'
                        }}
                        onMouseOver={(e) => {
                          e.currentTarget.style.background = 'rgba(239, 68, 68, 0.12)';
                        }}
                        onMouseOut={(e) => {
                          e.currentTarget.style.background = 'transparent';
                        }}
                      >
                        退出登录
                      </button>
                    </div>
                  </div>
                </div>
              </>
            ) : (
              /* 未登录状态 (带推广期专属礼包引导气泡) */
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div 
                  onClick={() => onShowAuthModal?.()}
                  style={{
                    background: 'rgba(255, 100, 30, 0.12)',
                    border: '1px solid rgba(255, 100, 30, 0.35)',
                    color: 'var(--color-accent)',
                    padding: '5px 12px',
                    borderRadius: '20px',
                    fontSize: '0.82rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    transition: 'all 0.2s ease',
                    boxShadow: '0 2px 8px rgba(255, 100, 30, 0.15)'
                  }}
                  onMouseOver={(e) => (e.currentTarget.style.background = 'rgba(255, 100, 30, 0.22)')}
                  onMouseOut={(e) => (e.currentTarget.style.background = 'rgba(255, 100, 30, 0.12)')}
                >
                  <span>注册立送 500 Credits</span>
                </div>

                <div className="nav-user-dropdown-container">
                  <button 
                    onClick={() => onShowAuthModal?.()}
                    className="sand-btn"
                    style={{
                      padding: '8px 18px',
                      fontSize: '0.92rem',
                      borderRadius: 'var(--border-radius)',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px'
                    }}
                  >
                    登录 / 注册
                    <span style={{ fontSize: '0.65rem', opacity: 0.8 }}>▼</span>
                  </button>

                  <div className="nav-user-dropdown-menu">
                    <div style={{
                      background: dark ? 'rgba(15, 23, 42, 0.98)' : 'rgba(255, 255, 255, 0.98)',
                      backdropFilter: 'blur(25px)',
                      WebkitBackdropFilter: 'blur(25px)',
                      boxShadow: '0 12px 35px rgba(0,0,0,0.22)',
                      border: dark ? '1px solid rgba(255, 255, 255, 0.15)' : '1px solid rgba(18, 18, 18, 0.1)',
                      borderRadius: '12px',
                      padding: '6px',
                      width: '140px',
                      display: 'flex',
                      flexDirection: 'column'
                    }}>
                      <button 
                        onClick={() => onShowAuthModal?.()}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: 'var(--color-text)',
                          fontSize: '0.9rem',
                          textAlign: 'left',
                          padding: '10px 14px',
                          borderRadius: '8px',
                          width: '100%',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '8px',
                          transition: 'background 0.15s, color 0.15s'
                        }}
                        onMouseOver={(e) => {
                          e.currentTarget.style.background = 'rgba(255, 100, 30, 0.12)';
                          e.currentTarget.style.color = 'var(--color-accent)';
                        }}
                        onMouseOut={(e) => {
                          e.currentTarget.style.background = 'transparent';
                          e.currentTarget.style.color = 'var(--color-text)';
                        }}
                      >
                        登录账号
                      </button>
                      <button 
                        onClick={() => onShowAuthModal?.()}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: 'var(--color-text)',
                          fontSize: '0.9rem',
                          textAlign: 'left',
                          padding: '10px 14px',
                          borderRadius: '8px',
                          width: '100%',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '8px',
                          transition: 'background 0.15s, color 0.15s'
                        }}
                        onMouseOver={(e) => {
                          e.currentTarget.style.background = 'rgba(255, 100, 30, 0.12)';
                          e.currentTarget.style.color = 'var(--color-accent)';
                        }}
                        onMouseOut={(e) => {
                          e.currentTarget.style.background = 'transparent';
                          e.currentTarget.style.color = 'var(--color-text)';
                        }}
                      >
                        注册新账号
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </header>

      {/* 📱 移动端折叠菜单抽屉 */}
      {isMobile && mobileMenuOpen && (
        <div style={{
          background: dark ? 'rgba(9, 8, 8, 0.98)' : 'rgba(255, 255, 255, 0.98)',
          borderBottom: dark ? '1px solid rgba(255, 255, 255, 0.1)' : '1px solid rgba(18, 18, 18, 0.05)',
          borderRadius: '0 0 var(--border-radius) var(--border-radius)',
          backdropFilter: 'blur(20px)',
          WebkitBackdropFilter: 'blur(20px)',
          padding: '16px 24px',
          display: 'flex',
          flexDirection: 'column',
          gap: '16px',
          animation: 'navFadeIn 0.25s ease-out',
          boxShadow: '0 15px 30px rgba(0,0,0,0.1)'
        }}>
          <Link href="/news" onClick={() => setMobileMenuOpen(false)} style={{ textDecoration: 'none', color: 'var(--color-text)', fontSize: '1.1rem', fontWeight: 400, padding: '8px 0', display: 'block' }}>
            每日资讯
          </Link>
          <Link href="/wiki" onClick={() => setMobileMenuOpen(false)} style={{ textDecoration: 'none', color: 'var(--color-text)', fontSize: '1.1rem', fontWeight: 400, padding: '8px 0', display: 'block' }}>
            行业百科
          </Link>
          <Link href="/reports" onClick={() => setMobileMenuOpen(false)} style={{ textDecoration: 'none', color: 'var(--color-text)', fontSize: '1.1rem', fontWeight: 400, padding: '8px 0', display: 'block' }}>
            报告大厅
          </Link>
          <Link href="/my-graph" onClick={() => setMobileMenuOpen(false)} style={{ textDecoration: 'none', color: 'var(--color-text)', fontSize: '1.1rem', fontWeight: 400, padding: '8px 0', display: 'block' }}>
            个人图谱
          </Link>
          <button 
            onClick={() => { setMobileMenuOpen(false); handleOpenCustomReport(); }} 
            style={{ background: 'transparent', border: 'none', color: 'var(--color-text)', fontSize: '1.1rem', fontWeight: 400, padding: '8px 0', width: '100%', textAlign: 'left', cursor: 'pointer' }} 
          >
            报告定制
          </button>
          <button 
            onClick={() => { setMobileMenuOpen(false); handleOpenFeedback(); }} 
            style={{ background: 'transparent', border: 'none', color: 'var(--color-text)', fontSize: '1.1rem', fontWeight: 400, padding: '8px 0', width: '100%', textAlign: 'left', cursor: 'pointer' }} 
          >
            问题反馈
          </button>
          <Link href="/guide" onClick={() => setMobileMenuOpen(false)} style={{ textDecoration: 'none', color: 'var(--color-accent)', fontSize: '1.1rem', fontWeight: 500, padding: '8px 0', display: 'block' }}>
            使用指南
          </Link>
          
          <hr style={{ border: 'none', borderTop: dark ? '1px solid rgba(255,255,255,0.1)' : '1px solid rgba(18,18,18,0.05)', margin: '8px 0' }} />
          
          {userId ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ color: 'var(--color-text)', fontSize: '1.1rem' }}>
                剩余点数: <b style={{ color: 'var(--color-accent)' }}>{displayCredits}</b> Credits
              </div>
              <div style={{ color: 'var(--color-text)', fontSize: '1.1rem', fontWeight: 500 }}>
                昵称: {nickname || userId.substring(0, 8)}
              </div>
              {userRole === 'admin' && (
                <Link href="/admin" onClick={() => setMobileMenuOpen(false)} style={{ textDecoration: 'none', color: 'var(--color-accent)', fontSize: '1.1rem', fontWeight: 400, padding: '8px 0', display: 'block' }}>
                  管理后台
                </Link>
              )}
              {userRole === 'admin' && onShowUploadModal && (
                <button 
                  onClick={() => { setMobileMenuOpen(false); onShowUploadModal(); }}
                  style={{ background: 'transparent', border: 'none', color: 'var(--color-text)', fontSize: '1.1rem', fontWeight: 400, padding: '8px 0', width: '100%', textAlign: 'left', cursor: 'pointer' }}
                >
                  上传新报告
                </button>
              )}
              <button 
                onClick={() => { setMobileMenuOpen(false); setShowChangePassword(true); }}
                style={{ background: 'transparent', border: 'none', color: 'var(--color-text)', fontSize: '1.1rem', fontWeight: 400, padding: '8px 0', width: '100%', textAlign: 'left', cursor: 'pointer' }}
              >
                修改密码
              </button>
              <button 
                onClick={() => { setMobileMenuOpen(false); handleLogout(); }}
                style={{ background: 'transparent', border: 'none', color: '#ef4444', fontSize: '1.1rem', fontWeight: 400, padding: '8px 0', width: '100%', textAlign: 'left', cursor: 'pointer' }}
              >
                退出登录
              </button>
            </div>
          ) : (
            <button 
              onClick={() => { setMobileMenuOpen(false); onShowAuthModal?.(); }}
              style={{
                background: 'var(--color-accent)',
                color: '#ffffff',
                border: 'none',
                padding: '12px',
                borderRadius: 'var(--border-radius)',
                cursor: 'pointer',
                fontWeight: 500,
                textAlign: 'center',
                fontSize: '1rem',
                width: '100%'
              }}
            >
              登录 / 注册
            </button>
          )}
        </div>
      )}
      {showChangePassword && (
        <ChangePasswordModal
          isOpen={showChangePassword}
          onClose={() => setShowChangePassword(false)}
        />
      )}
      {showFeedbackModal && (
        <FeedbackModal
          isOpen={showFeedbackModal}
          onClose={() => setShowFeedbackModal(false)}
          userId={userId}
          userEmail={userEmail}
          onShowAuthModal={onShowAuthModal}
          mode={feedbackModalTab}
        />
      )}

      {/* 注入淡入动画与 CSS Hover 悬浮下拉规则 */}
      <style jsx global>{`
        @keyframes navFadeIn {
          from { opacity: 0; transform: translateY(6px); }
          to { opacity: 1; transform: translateY(0); }
        }
        .nav-menu-item:hover {
          color: var(--color-accent) !important;
        }

        /* 登录/用户下拉菜单容器与物理桥接 */
        .nav-user-dropdown-container {
          position: relative;
          display: inline-block;
          padding-bottom: 12px; /* 物理安全过渡桥，保证划向菜单时不中断 */
          margin-bottom: -12px;
          z-index: 99999;
        }

        .nav-user-dropdown-menu {
          position: absolute;
          right: 0;
          top: 100%;
          padding-top: 4px;
          opacity: 0;
          visibility: hidden;
          pointer-events: none;
          transform: translateY(6px);
          transition: opacity 0.18s cubic-bezier(0.16, 1, 0.3, 1), transform 0.18s cubic-bezier(0.16, 1, 0.3, 1), visibility 0.18s;
          z-index: 999999;
        }

        /* 鼠标悬停即刻展开，硬件加速渲染，不依赖任何 JS 状态 */
        .nav-user-dropdown-container:hover .nav-user-dropdown-menu {
          opacity: 1 !important;
          visibility: visible !important;
          pointer-events: auto !important;
          transform: translateY(0) !important;
        }
      `}</style>
    </div>
  );
}
