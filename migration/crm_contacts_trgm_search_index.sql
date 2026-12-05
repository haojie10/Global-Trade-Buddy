-- ==============================================================================
-- crm_contacts 模糊搜索加速（pg_trgm GIN 索引）
-- 背景：后台综合搜索对 6 个字段做 ILIKE '%kw%'，生产实测全表扫描 ~1s（19.8 万行）
-- 说明：
--   * CONCURRENTLY 在线建索引，不阻塞读写；但不能放在事务里，需逐条执行
--     （推荐使用 bin/apply-contacts-search-index.js 执行，会自动校验并处理失败残留）
--   * 关键词 >= 3 个字符时走索引；1~2 个字符仍会全表扫描
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_crm_contacts_trgm_company_name       ON crm_contacts USING gin (company_name gin_trgm_ops);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_crm_contacts_trgm_clean_company_name ON crm_contacts USING gin (clean_company_name gin_trgm_ops);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_crm_contacts_trgm_website_domain     ON crm_contacts USING gin (website_domain gin_trgm_ops);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_crm_contacts_trgm_email_domain       ON crm_contacts USING gin (email_domain gin_trgm_ops);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_crm_contacts_trgm_email              ON crm_contacts USING gin (email gin_trgm_ops);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_crm_contacts_trgm_contact_name       ON crm_contacts USING gin (contact_name gin_trgm_ops);

ANALYZE crm_contacts;

-- 回滚（如需）：
-- DROP INDEX CONCURRENTLY IF EXISTS idx_crm_contacts_trgm_company_name;
-- DROP INDEX CONCURRENTLY IF EXISTS idx_crm_contacts_trgm_clean_company_name;
-- DROP INDEX CONCURRENTLY IF EXISTS idx_crm_contacts_trgm_website_domain;
-- DROP INDEX CONCURRENTLY IF EXISTS idx_crm_contacts_trgm_email_domain;
-- DROP INDEX CONCURRENTLY IF EXISTS idx_crm_contacts_trgm_email;
-- DROP INDEX CONCURRENTLY IF EXISTS idx_crm_contacts_trgm_contact_name;
