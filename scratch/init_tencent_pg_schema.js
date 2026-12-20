require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
if (!process.env.DATABASE_URL) { console.error('缺少 DATABASE_URL：请在项目根目录 .env 中配置'); process.exit(1); }
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const connectionString = process.env.DATABASE_URL;

async function initSchema() {
  const client = new Client({
    connectionString,
    connectionTimeoutMillis: 10000
  });

  try {
    console.log("Connecting to Tencent Cloud PostgreSQL...");
    await client.connect();
    console.log("Connected!");

    const sqlPath = path.join(__dirname, '../init_tencent_db.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');

    console.log("Executing init_tencent_db.sql...");
    await client.query(sql);
    console.log("Schema initialized successfully!");

    const tablesRes = await client.query(`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = 'public'
    `);
    console.log("\nNew Tables created:", tablesRes.rows.map(r => r.table_name));

    const userRes = await client.query("SELECT id, phone_number, email, role, nickname FROM users");
    console.log("\nDefault Admin Users:", userRes.rows);

  } catch (err) {
    console.error("Init Error:", err);
  } finally {
    await client.end();
  }
}

initSchema();
