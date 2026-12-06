-- ==============================================================================
-- 导入全球七大市场采购商联系人至 GTB 买手核心库 (crm_contacts)
-- 状态体系: valid (绿标) | risky (黄标) | unverified (白标)
-- 特性:
--   1. 基于 email 唯一索引 100% 幂等去重
--   2. verify_status 严格「只升不降」(valid > risky > unverified，且保留已有 invalid)
--   3. 保留个人免费邮箱并带「个人邮箱」标签；保留缺失字段智能补全
-- ==============================================================================

-- 1. 创建临时中转表
CREATE TEMP TABLE staging_7m_contacts (
    email VARCHAR(255),
    company_name TEXT,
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
    verify_status VARCHAR(50),
    last_verified_at TIMESTAMP WITH TIME ZONE,
    verify_provider VARCHAR(50),
    marketing_status VARCHAR(50),
    send_count INTEGER,
    last_sent_at TIMESTAMP WITH TIME ZONE,
    last_opened_at TIMESTAMP WITH TIME ZONE,
    last_replied_at TIMESTAMP WITH TIME ZONE,
    do_not_contact INTEGER,
    tags TEXT,
    gender VARCHAR(20),
    birthday VARCHAR(50),
    department VARCHAR(100),
    social_linkedin TEXT,
    social_whatsapp VARCHAR(100),
    notes TEXT
);

-- 2. 流式加载 CSV
\copy staging_7m_contacts FROM 'migration/seven_markets_crm_contacts.csv' WITH (FORMAT csv, HEADER true);

-- 3. 幂等写入 crm_contacts（状态只升不降 + 补全缺失字段）
INSERT INTO crm_contacts (
    email, company_name, clean_company_name, website, website_domain, email_domain,
    contact_name, job_title, phone, fax, address, zip_code, country,
    source_session, industry, products, verify_status, last_verified_at, verify_provider,
    marketing_status, send_count, do_not_contact, tags, gender, birthday,
    department, social_linkedin, social_whatsapp, notes
)
SELECT
    s.email, s.company_name, s.clean_company_name, NULLIF(s.website, ''), NULLIF(s.website_domain, ''), s.email_domain,
    NULLIF(s.contact_name, ''), NULLIF(s.job_title, ''), NULLIF(s.phone, ''), NULLIF(s.fax, ''),
    NULLIF(s.address, ''), NULLIF(s.zip_code, ''), NULLIF(s.country, ''),
    s.source_session, s.industry, NULLIF(s.products, ''), s.verify_status, s.last_verified_at, s.verify_provider,
    s.marketing_status, COALESCE(s.send_count, 0), COALESCE(s.do_not_contact, 0), s.tags, s.gender, NULLIF(s.birthday, ''),
    NULLIF(s.department, ''), NULLIF(s.social_linkedin, ''), NULLIF(s.social_whatsapp, ''), NULLIF(s.notes, '')
FROM staging_7m_contacts s
ON CONFLICT (email) DO UPDATE SET
    verify_status = CASE
        WHEN crm_contacts.verify_status = 'valid' THEN 'valid'
        WHEN crm_contacts.verify_status = 'invalid' THEN 'invalid'
        WHEN EXCLUDED.verify_status = 'valid' THEN 'valid'
        WHEN crm_contacts.verify_status IN ('risky', 'catch_all') THEN crm_contacts.verify_status
        WHEN EXCLUDED.verify_status = 'risky' THEN 'risky'
        ELSE COALESCE(crm_contacts.verify_status, EXCLUDED.verify_status)
    END,
    last_verified_at = CASE
        WHEN crm_contacts.verify_status = 'valid' THEN crm_contacts.last_verified_at
        WHEN crm_contacts.verify_status = 'invalid' THEN crm_contacts.last_verified_at
        WHEN EXCLUDED.verify_status = 'valid' THEN EXCLUDED.last_verified_at
        ELSE crm_contacts.last_verified_at
    END,
    verify_provider = CASE
        WHEN crm_contacts.verify_status IN ('valid', 'invalid') THEN crm_contacts.verify_provider
        WHEN EXCLUDED.verify_status = 'valid' THEN EXCLUDED.verify_provider
        WHEN crm_contacts.verify_provider IS NULL OR crm_contacts.verify_provider = '' THEN EXCLUDED.verify_provider
        ELSE crm_contacts.verify_provider
    END,
    contact_name = COALESCE(NULLIF(crm_contacts.contact_name, ''), EXCLUDED.contact_name),
    job_title = COALESCE(NULLIF(crm_contacts.job_title, ''), EXCLUDED.job_title),
    department = COALESCE(NULLIF(crm_contacts.department, ''), EXCLUDED.department),
    social_linkedin = COALESCE(NULLIF(crm_contacts.social_linkedin, ''), EXCLUDED.social_linkedin),
    website = COALESCE(NULLIF(crm_contacts.website, ''), EXCLUDED.website),
    website_domain = COALESCE(NULLIF(crm_contacts.website_domain, ''), EXCLUDED.website_domain),
    products = COALESCE(NULLIF(crm_contacts.products, ''), EXCLUDED.products),
    country = COALESCE(NULLIF(crm_contacts.country, ''), EXCLUDED.country),
    tags = CASE
        WHEN crm_contacts.tags IS NULL OR crm_contacts.tags = '' THEN EXCLUDED.tags
        WHEN EXCLUDED.tags IS NULL OR EXCLUDED.tags = '' THEN crm_contacts.tags
        WHEN crm_contacts.tags LIKE '%' || EXCLUDED.tags || '%' THEN crm_contacts.tags
        ELSE crm_contacts.tags || ', ' || EXCLUDED.tags
    END,
    notes = COALESCE(NULLIF(crm_contacts.notes, ''), EXCLUDED.notes),
    updated_at = CURRENT_TIMESTAMP;

-- 4. 输出全库状态分布统计
SELECT
    verify_status,
    COUNT(*) AS total_count,
    COUNT(*) FILTER (WHERE tags LIKE '%个人邮箱%') AS personal_email_count
FROM crm_contacts
GROUP BY verify_status
ORDER BY total_count DESC;
