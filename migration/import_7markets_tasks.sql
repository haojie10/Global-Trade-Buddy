-- ==============================================================================
-- 导入全球七大市场高频采购商至 GTB 任务调度中心 (research_tasks)
-- 批次: '2026全球七大市场高频采购商批次' | priority = 100 | tag = 'antigravity'
-- 特性:
--   1. 按「企业名称 OR 官网根域名」双轨幂等去重，绝不重复插入，不降级已有高优任务
--   2. 已前置剔除物流/货代/银行/政府/学校/非贸易主体
--   3. 自动挂接 reports 表中已发布的深度研报并标记 completed
-- ==============================================================================

-- 1. 确保字段兼容
ALTER TABLE research_tasks ADD COLUMN IF NOT EXISTS tag VARCHAR(50);
ALTER TABLE research_tasks ALTER COLUMN industry TYPE VARCHAR(500);

-- 2. 创建临时中转表
CREATE TEMP TABLE staging_7m_tasks (
    company_name VARCHAR(255),
    country VARCHAR(100),
    website VARCHAR(500),
    industry VARCHAR(500),
    tag VARCHAR(50),
    batch_name VARCHAR(64),
    priority INTEGER,
    source_type VARCHAR(32),
    status VARCHAR(32),
    norm_name TEXT,
    norm_domain TEXT
);

-- 3. 流式加载 CSV
\copy staging_7m_tasks (company_name, country, website, industry, tag, batch_name, priority, source_type, status) FROM 'migration/seven_markets_research_tasks.csv' WITH (FORMAT csv, HEADER true);

-- 4. 预计算规范化键并建临时索引
UPDATE staging_7m_tasks
SET norm_name = LOWER(TRIM(company_name)),
    norm_domain = CASE
        WHEN website IS NOT NULL AND LENGTH(TRIM(website)) > 4 THEN
            LOWER(REGEXP_REPLACE(REGEXP_REPLACE(TRIM(website), '^https?://(www\.)?', ''), '/.*$', ''))
        ELSE ''
    END;

CREATE INDEX idx_stg_7m_name ON staging_7m_tasks(norm_name);
CREATE INDEX idx_stg_7m_domain ON staging_7m_tasks(norm_domain) WHERE norm_domain != '';

-- 5. 构建现有任务池的规范化查找集合，实现毫秒级防重插入
CREATE TEMP TABLE existing_task_keys AS
SELECT
    LOWER(TRIM(company_name)) AS norm_name,
    CASE
        WHEN website IS NOT NULL AND LENGTH(TRIM(website)) > 4 THEN
            LOWER(REGEXP_REPLACE(REGEXP_REPLACE(TRIM(website), '^https?://(www\.)?', ''), '/.*$', ''))
        ELSE ''
    END AS norm_domain
FROM research_tasks;

CREATE INDEX idx_ex_task_name ON existing_task_keys(norm_name);
CREATE INDEX idx_ex_task_domain ON existing_task_keys(norm_domain) WHERE norm_domain != '';

-- 6. 仅插入库中尚不存在的新企业（按公司名 OR 非空官网根域名双轨去重）
INSERT INTO research_tasks (
    company_name, country, website, industry, tag, batch_name, priority, source_type, status
)
SELECT
    s.company_name, s.country, NULLIF(s.website, ''), s.industry, s.tag, s.batch_name, s.priority, s.source_type, s.status
FROM staging_7m_tasks s
WHERE NOT EXISTS (
    SELECT 1 FROM existing_task_keys e
    WHERE e.norm_name = s.norm_name
)
AND (
    s.norm_domain = ''
    OR NOT EXISTS (
        SELECT 1 FROM existing_task_keys e
        WHERE e.norm_domain = s.norm_domain
    )
);

-- 7. 自动挂接 reports 库中已有研报（预建索引临时表，避免 OR 嵌套循环，< 0.5 秒完成）
CREATE TEMP TABLE report_lookup AS
SELECT DISTINCT ON (norm_title) id, norm_title
FROM (
    SELECT id, LOWER(TRIM(SPLIT_PART(title, ' - ', 1))) AS norm_title FROM reports WHERE title IS NOT NULL
    UNION ALL
    SELECT id, LOWER(TRIM(title)) AS norm_title FROM reports WHERE title IS NOT NULL
) sub
WHERE norm_title != '';

CREATE INDEX idx_report_lookup_title ON report_lookup(norm_title);

UPDATE research_tasks t
SET status = 'completed',
    report_id = rl.id,
    report_url = 'https://marketgraphic.cn/reports/' || rl.id::text
FROM report_lookup rl
WHERE t.batch_name = '2026全球七大市场高频采购商批次'
  AND t.report_id IS NULL
  AND LOWER(TRIM(t.company_name)) = rl.norm_title;

-- 8. 若前置标了 completed 但未挂接到 report_id 的，回退为 pending 或保留核查（避免无 report_id 的空 completed）
UPDATE research_tasks
SET status = 'pending'
WHERE batch_name = '2026全球七大市场高频采购商批次'
  AND status = 'completed'
  AND report_id IS NULL;

-- 9. 输出本次导入结果统计
SELECT batch_name, priority, tag, status, COUNT(*) AS total_count
FROM research_tasks
WHERE batch_name = '2026全球七大市场高频采购商批次'
GROUP BY batch_name, priority, tag, status
ORDER BY status ASC;
