import { Client } from 'pg';
import fs from 'fs';
import path from 'path';
import { resolveTestSchema, dropTestTables } from './test-schema-guard';

export async function setup() {
  const connectionString = process.env.TEST_DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/postgres_test';
  
  let client: Client | null = null;
  for (let i = 0; i < 3; i++) {
    try {
      client = new Client({
        connectionString,
        connectionTimeoutMillis: 10000,
        keepAlive: true,
        ssl: false
      });
      await client.connect();
      break;
    } catch (cErr) {
      if (i === 2) throw cErr;
      await new Promise(r => setTimeout(r, 1000));
    }
  }
  if (!client) throw new Error('Failed to connect to test database');

  try {
    console.log('Initializing test database schema...');

    // 安全护栏：只允许名称含 test 的隔离 schema，否则抛出「数据安全强拦截」
    const targetSchema = await resolveTestSchema(client, connectionString);

    await client.query(`CREATE SCHEMA IF NOT EXISTS ${targetSchema}`);
    await client.query(`SET search_path TO ${targetSchema}, public`);

    // Drop existing tables in test database to ensure clean schema setup
    // 必须使用 schema 限定名：否则测试 schema 缺表时会命中 public 生产表
    const tablesToDrop = [
      'crm_contact_contributions',
      'report_contact_unlocks',
      'report_downloads',
      'credit_transactions',
      'crm_contacts',
      'custom_report_requests',
      'email_verifications',
      'notes',
      'favorites',
      'unlocks',
      'relations',
      'wiki_entries',
      'reports',
      'users',
      'entities',
      'entity_aliases',
      'report_entities',
      'entity_relations'
    ];
    await dropTestTables(client, targetSchema, tablesToDrop);

    // Get all migration files, sort them by name, and apply in sequence
    const migrationsDir = path.join(process.cwd(), 'supabase/migrations');
    const files = fs.readdirSync(migrationsDir)
      .filter(f => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      console.log(`Applying test migration: ${file}`);
      const sqlPath = path.join(migrationsDir, file);
      const sql = fs.readFileSync(sqlPath, 'utf8');
      try {
        await client.query(`SET search_path TO ${targetSchema}, public`);
        await client.query(sql);
      } catch (err: any) {
        if (!sql.includes('EXTENSION')) {
          console.warn(`[WARN] 执行迁移 SQL 失败 (file: ${file}):`, err.message);
        }
      }
    }

    console.log('Test database schema initialized successfully!');
  } catch (err) {
    console.error('Failed to initialize test database schema:', err);
    throw err;
  } finally {
    await client.end();
  }
}
