require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
if (!process.env.DATABASE_URL) { console.error('缺少 DATABASE_URL：请在项目根目录 .env 中配置'); process.exit(1); }
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL
});

async function check() {
  try {
    const res = await pool.query("SELECT id, title, category, market_region, created_at FROM reports WHERE title ILIKE '%Liverpool%' OR title ILIKE '%电饭锅%' ORDER BY created_at DESC");
    console.log('Reports in DB:', JSON.stringify(res.rows, null, 2));

    const reqRes = await pool.query("SELECT id, contact_email, request_type, status, report_id FROM custom_report_requests ORDER BY created_at DESC LIMIT 5");
    console.log('Custom Requests in DB:', JSON.stringify(reqRes.rows, null, 2));
  } catch (e) {
    console.error('Query error:', e);
  } finally {
    await pool.end();
  }
}

check();
