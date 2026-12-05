#!/usr/bin/env node
/**
 * 为 crm_contacts 创建模糊搜索 trigram 索引，并验证效果。
 * 对应 SQL：migration/crm_contacts_trgm_search_index.sql
 *
 * 用法（在服务器项目根目录）：
 *   node bin/apply-contacts-search-index.js            # 预检 + 建索引 + 验证
 *   node bin/apply-contacts-search-index.js --check    # 只做只读预检与验证，不建索引
 *   --skip-precheck   跳过报告 meta 位置预检（约 15 秒）
 *   --move-ext        先把 pg_trgm 扩展移到 public schema（仅在脚本提示时使用）
 *
 * 安全性：CREATE INDEX CONCURRENTLY 在线创建，不锁表、不影响网站读写；可重复执行。
 */
const path = process.cwd();
require(path + '/node_modules/dotenv').config({ path: path + '/.env', quiet: true });
const { Client } = require(path + '/node_modules/pg');

const CHECK_ONLY = process.argv.includes('--check');
const COLUMNS = ['company_name', 'clean_company_name', 'website_domain', 'email_domain', 'email', 'contact_name'];
const HEAD_CHARS = 16000; // 与 lib/admin-contacts-cache.ts 中 REPORT_HEAD_CHARS 保持一致

(async () => {
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  const timed = async (label, sql, params) => {
    const s = Date.now();
    const r = await c.query(sql, params);
    console.log(`[${label}] ${Date.now() - s}ms`);
    return r;
  };

  // ── 1. 预检：报告 meta 标签是否都位于 HTML 头部（验证缓存截取的正确性）──
  if (!process.argv.includes('--skip-precheck')) {
  console.log('\n== 1. 预检：报告 meta 标签位置 ==');
  const pre = await timed('meta 位置统计（约 10 秒）', `
    SELECT
      COUNT(*) FILTER (WHERE POSITION('company_website' IN content_html) > ${HEAD_CHARS}) AS site_beyond,
      COUNT(*) FILTER (WHERE POSITION('company_name' IN content_html) > ${HEAD_CHARS}) AS name_beyond,
      MAX(POSITION('company_website' IN content_html)) AS max_site_pos,
      MAX(POSITION('company_name' IN content_html)) AS max_name_pos
    FROM reports WHERE content_html IS NOT NULL`);
  console.log(pre.rows[0]);
  const p = pre.rows[0];
  if (Number(p.site_beyond) > 0 || Number(p.name_beyond) > 0) {
    console.log(`⚠️  有报告的 meta 标签超出前 ${HEAD_CHARS} 字符，请把以上结果发给开发确认后再部署缓存改动。`);
  } else {
    console.log(`✅ 所有报告的 meta 标签都在前 ${HEAD_CHARS} 字符内，截取方案安全。`);
  }
  await timed('截取头部后的报告扫描耗时', `
    SELECT SUBSTRING(LEFT(content_html, ${HEAD_CHARS}) FROM 'company_website["''][^>]*?content=["'']([^"'']+)["'']') s
    FROM reports WHERE content_html IS NOT NULL`);
  }

  // ── 2. 建索引 ──
  if (!CHECK_ONLY) {
    console.log('\n== 2. 创建 trigram 索引（CONCURRENTLY，不锁表）==');
    await c.query('CREATE EXTENSION IF NOT EXISTS pg_trgm');

    // pg_trgm 可能被装在非 public schema（不在 search_path 上时会报 operator class does not exist）
    if (process.argv.includes('--move-ext')) {
      console.log('  将 pg_trgm 扩展移动到 public schema ...');
      await c.query('ALTER EXTENSION pg_trgm SET SCHEMA public');
    }
    const ext = await c.query(`
      SELECT n.nspname AS schema, e.extversion AS version, current_setting('search_path') AS search_path
      FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pg_trgm'`);
    const { schema: extSchema, version, search_path } = ext.rows[0];
    console.log(`  pg_trgm ${version} 安装在 schema: ${extSchema}（当前 search_path: ${search_path}）`);
    if (/test/i.test(extSchema)) {
      console.log(`\n⛔ pg_trgm 装在测试 schema "${extSchema}" 里。生产索引若依赖它，测试重建该 schema 时会被连带删除。`);
      console.log(`   未创建任何索引。请把以上输出发给开发确认。确认后可用以下命令把扩展移到 public 再建索引：`);
      console.log(`   node /tmp/apply-idx.js --move-ext`);
      await c.end();
      return;
    }
    const opclass = `${extSchema === 'public' ? '' : `"${extSchema}".`}gin_trgm_ops`;
    for (const col of COLUMNS) {
      const name = `idx_crm_contacts_trgm_${col}`;
      // 之前失败遗留的 INVALID 索引先清理，否则 IF NOT EXISTS 会跳过
      const inv = await c.query(
        `SELECT 1 FROM pg_index i JOIN pg_class x ON x.oid = i.indexrelid WHERE x.relname = $1 AND NOT i.indisvalid`, [name]);
      if (inv.rowCount) {
        console.log(`  清理无效索引 ${name}`);
        await c.query(`DROP INDEX CONCURRENTLY IF EXISTS ${name}`);
      }
      await timed(`  ${name}`, `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${name} ON crm_contacts USING gin (${col} ${opclass})`);
    }
    await timed('  ANALYZE crm_contacts', 'ANALYZE crm_contacts');
  }

  // ── 3. 验证 ──
  console.log('\n== 3. 验证 ==');
  const idx = await c.query(`
    SELECT x.relname AS index, pg_size_pretty(pg_relation_size(x.oid)) AS size, i.indisvalid AS valid
    FROM pg_index i JOIN pg_class x ON x.oid = i.indexrelid
    WHERE x.relname LIKE 'idx_crm_contacts_trgm_%' ORDER BY 1`);
  console.table(idx.rows);

  const where = `WHERE (c.company_name ILIKE $1 OR c.clean_company_name ILIKE $1 OR c.website_domain ILIKE $1
                 OR c.email_domain ILIKE $1 OR c.email ILIKE $1 OR c.contact_name ILIKE $1)`;
  for (const kw of ['%walmart%', '%zzqxv%']) {
    await timed(`综合搜索 COUNT ${kw}`, `SELECT COUNT(*) FROM crm_contacts c ${where}`, [kw]);
    await timed(`综合搜索 列表 ${kw}`, `SELECT * FROM crm_contacts c ${where} ORDER BY c.id LIMIT 20`, [kw]);
  }
  const plan = await c.query(`EXPLAIN (ANALYZE) SELECT * FROM crm_contacts c ${where} ORDER BY c.id LIMIT 20`, ['%walmart%']);
  console.log(plan.rows.map(r => r['QUERY PLAN']).join('\n'));

  await c.end();
})().catch(e => { console.error('❌', e.message); process.exit(1); });
