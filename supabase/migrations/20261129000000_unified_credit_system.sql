-- ============================================================
-- 统一 Credit 点数体系、下载/联系人解锁权益表与 UGC 买手审核表
-- ============================================================

-- 1. 扩展 users 表：新增永久点数与周期点数双池字段
ALTER TABLE users ADD COLUMN IF NOT EXISTS permanent_credits INT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS subscription_credits INT DEFAULT 0;

-- 对历史存量用户执行慷慨兜底折算：MAX(500, download_quota * 10 + free_quota * 5)
UPDATE users
SET permanent_credits = GREATEST(500, COALESCE(download_quota, 0) * 10 + COALESCE(free_quota, 0) * 5)
WHERE permanent_credits IS NULL;

UPDATE users
SET subscription_credits = 0
WHERE subscription_credits IS NULL;

ALTER TABLE users ALTER COLUMN permanent_credits SET DEFAULT 500;
ALTER TABLE users ALTER COLUMN permanent_credits SET NOT NULL;
ALTER TABLE users ALTER COLUMN subscription_credits SET DEFAULT 0;
ALTER TABLE users ALTER COLUMN subscription_credits SET NOT NULL;

ALTER TABLE users DROP CONSTRAINT IF EXISTS check_permanent_credits;
ALTER TABLE users ADD CONSTRAINT check_permanent_credits CHECK (permanent_credits >= 0);

ALTER TABLE users DROP CONSTRAINT IF EXISTS check_subscription_credits;
ALTER TABLE users ADD CONSTRAINT check_subscription_credits CHECK (subscription_credits >= 0);

-- 2. 确保 crm_contacts 表存在（兼容测试库冷启动）并补充微信字段
CREATE TABLE IF NOT EXISTS crm_contacts (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE,
  company_name TEXT NOT NULL,
  clean_company_name TEXT,
  website TEXT,
  website_domain VARCHAR(255),
  email_domain VARCHAR(255),
  contact_name VARCHAR(255),
  job_title VARCHAR(255),
  phone VARCHAR(100),
  fax VARCHAR(100),
  address TEXT,
  zip_code VARCHAR(50),
  country VARCHAR(100),
  source_session TEXT,
  industry TEXT,
  products TEXT,
  verify_status VARCHAR(50) DEFAULT 'unverified',
  last_verified_at TIMESTAMP WITH TIME ZONE,
  verify_provider VARCHAR(50),
  marketing_status VARCHAR(50) DEFAULT 'idle',
  send_count INTEGER DEFAULT 0,
  last_sent_at TIMESTAMP WITH TIME ZONE,
  last_opened_at TIMESTAMP WITH TIME ZONE,
  last_replied_at TIMESTAMP WITH TIME ZONE,
  do_not_contact INTEGER DEFAULT 0,
  tags TEXT,
  gender VARCHAR(20) DEFAULT 'unknown',
  birthday VARCHAR(50),
  department VARCHAR(100),
  social_linkedin TEXT,
  social_whatsapp VARCHAR(100),
  social_wechat VARCHAR(100),
  notes TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE crm_contacts ADD COLUMN IF NOT EXISTS social_wechat VARCHAR(100);

CREATE INDEX IF NOT EXISTS idx_crm_contacts_website_domain ON crm_contacts(website_domain);
CREATE INDEX IF NOT EXISTS idx_crm_contacts_email_domain ON crm_contacts(email_domain);
CREATE INDEX IF NOT EXISTS idx_crm_contacts_clean_company ON crm_contacts(clean_company_name);

-- 3. 全站 Credit 收支流水表
CREATE TABLE IF NOT EXISTS credit_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta INT NOT NULL,
  balance_after INT NOT NULL,
  tx_type VARCHAR(40) NOT NULL CHECK (
    tx_type IN (
      'signup_bonus',
      'invite_bonus',
      'report_download',
      'contact_unlock',
      'contact_contribution',
      'admin_adjust'
    )
  ),
  ref_id TEXT,
  description TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_credit_tx_user_created ON credit_transactions (user_id, created_at DESC);

-- 4. 报告离线下载权益表（单账号单报告首次扣 10 点，后续复下免费）
CREATE TABLE IF NOT EXISTS report_downloads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  credits_spent INT NOT NULL DEFAULT 10,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  UNIQUE(user_id, report_id)
);

-- 5. 客户联系人解锁权益表（单账号单报告首次扣 5 点，后续复看免费）
CREATE TABLE IF NOT EXISTS report_contact_unlocks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  credits_spent INT NOT NULL DEFAULT 5,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  UNIQUE(user_id, report_id)
);

-- 6. UGC 用户补充采购联系人待审核表
CREATE TABLE IF NOT EXISTS crm_contact_contributions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  submitted_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_name TEXT NOT NULL,
  website_domain VARCHAR(255),
  contact_name VARCHAR(255) NOT NULL,
  email VARCHAR(255) NOT NULL,
  email_domain VARCHAR(255),
  job_title VARCHAR(255),
  department VARCHAR(100),
  phone VARCHAR(100),
  social_whatsapp VARCHAR(100),
  social_wechat VARCHAR(100),
  social_linkedin TEXT,
  notes TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reward_credits INT NOT NULL DEFAULT 10,
  reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMP WITH TIME ZONE,
  review_note TEXT,
  crm_contact_id INT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_contrib_status_created ON crm_contact_contributions (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_contrib_report_id ON crm_contact_contributions (report_id);
CREATE INDEX IF NOT EXISTS idx_contrib_email_lower ON crm_contact_contributions (LOWER(email));
