// Read-only diagnostics for crm_contacts admin query performance
// 在项目根目录下运行：使用当前目录的 .env 与 node_modules
const path = process.cwd();
require(path + '/node_modules/dotenv').config({ path: path + '/.env', quiet: true });
const { Client } = require(path + '/node_modules/pg');

(async () => {
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  await c.query('SET default_transaction_read_only = on');
  const t = async (label, sql, params) => {
    const s = Date.now();
    const r = await c.query(sql, params);
    console.log(`\n[${label}] ${Date.now() - s}ms rows=${r.rowCount}`);
    return r;
  };

  let r = await t('counts', `SELECT (SELECT COUNT(*) FROM crm_contacts) contacts, (SELECT COUNT(*) FROM reports) reports, (SELECT COUNT(*) FROM reports WHERE content_html IS NOT NULL) reports_html`);
  console.log(r.rows[0]);
  r = await t('sizes', `SELECT relname, pg_size_pretty(pg_total_relation_size(oid)) total, pg_size_pretty(pg_relation_size(oid)) heap FROM pg_class WHERE relname IN ('crm_contacts','reports')`);
  console.table(r.rows);
  r = await t('html size', `SELECT pg_size_pretty(SUM(pg_column_size(content_html))::bigint) total, pg_size_pretty(AVG(pg_column_size(content_html))::bigint) avg FROM reports`);
  console.log(r.rows[0]);
  r = await t('indexes', `SELECT indexname, indexdef FROM pg_indexes WHERE tablename='crm_contacts'`);
  r.rows.forEach(x => console.log(' ', x.indexdef));
  r = await t('reports cols', `SELECT column_name FROM information_schema.columns WHERE table_name='reports' AND column_name IN ('website_domain','clean_company')`);
  console.log(r.rows);
  r = await t('extensions', `SELECT name, installed_version FROM pg_available_extensions WHERE name IN ('pg_trgm','pg_stat_statements')`);
  console.table(r.rows);
  r = await t('server', `SELECT version(), current_setting('shared_buffers') sb, current_setting('work_mem') wm`);
  console.log(r.rows[0]);

  // Step 1: reports regex scan (runs on EVERY request)
  await t('Q1 reports regex scan', `
    SELECT r.id, r.title, r.category, r.market_region, e.canonical_name,
      SUBSTRING(r.content_html FROM 'company_website["''][^>]*?content=["'']([^"'']+)["'']') AS meta_site,
      SUBSTRING(r.content_html FROM 'company_name["''][^>]*?content=["'']([^"'']+)["'']') AS meta_comp
    FROM reports r LEFT JOIN entities e ON r.primary_entity_id = e.id
    WHERE r.content_html IS NOT NULL`);

  await t('Q2 global stats', `SELECT COUNT(*)::int, COUNT(DISTINCT website_domain)::int, COUNT(CASE WHEN verify_status='valid' THEN 1 END)::int, COUNT(CASE WHEN verify_status='unverified' THEN 1 END)::int FROM crm_contacts`);
  await t('Q3 count no filter', `SELECT COUNT(*)::int FROM crm_contacts c`);
  await t('Q4 list page1', `SELECT * FROM crm_contacts c ORDER BY c.id ASC LIMIT 20 OFFSET 0`);
  await t('Q4b list page 5000', `SELECT * FROM crm_contacts c ORDER BY c.id ASC LIMIT 20 OFFSET 100000`);

  const kw = '%walmart%';
  const allWhere = `WHERE (c.company_name ILIKE $1 OR c.clean_company_name ILIKE $1 OR c.website_domain ILIKE $1 OR c.email_domain ILIKE $1 OR c.email ILIKE $1 OR c.contact_name ILIKE $1)`;
  await t('Q5 search all count', `SELECT COUNT(*)::int FROM crm_contacts c ${allWhere}`, [kw]);
  await t('Q6 search all list', `SELECT * FROM crm_contacts c ${allWhere} ORDER BY c.id LIMIT 20`, [kw]);
  await t('Q6b search rare kw list', `SELECT * FROM crm_contacts c ${allWhere} ORDER BY c.id LIMIT 20`, ['%zzqxv%']);
  r = await c.query(`EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM crm_contacts c ${allWhere} ORDER BY c.id LIMIT 20`, ['%zzqxv%']);
  console.log(r.rows.map(x => x['QUERY PLAN']).join('\n'));

  await c.end();
})().catch(e => { console.error(e); process.exit(1); });
