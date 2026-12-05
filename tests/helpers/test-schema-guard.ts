/**
 * 测试数据库安全护栏
 *
 * 背景：测试会对目标 schema 执行 DROP / DELETE。如果语句不带 schema 前缀，而
 * search_path 为 "test_schema, public"，当 test_schema 中缺少某表时，PostgreSQL
 * 会命中 public 中的同名表——即误删生产数据。这里统一：
 *   1. 只允许名称包含 "test" 的 schema；
 *   2. 所有清理语句都使用 schema 限定名，且只操作测试 schema 中真实存在的表。
 */

type Queryable = { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> };

const SAFE_IDENT = /^[a-zA-Z0-9_]+$/;

function assertTestSchema(schema: string): void {
  if (!schema || !SAFE_IDENT.test(schema) || schema === 'public' || !schema.toLowerCase().includes('test')) {
    throw new Error(
      `【数据安全强拦截】测试目标 schema "${schema}" 不是隔离的测试 schema，已拒绝执行。` +
        '请确保 TEST_DATABASE_URL 带有 ?options=-csearch_path%3Dtest_schema 参数！'
    );
  }
}

/** 解析并校验测试 schema（连接串 search_path 参数优先，其次 SHOW search_path 第一项） */
export async function resolveTestSchema(client: Queryable, connectionString: string): Promise<string> {
  const m =
    connectionString.match(/search_path%3D([a-zA-Z0-9_]+)/i) || connectionString.match(/search_path=([a-zA-Z0-9_]+)/i);
  let schema = m?.[1] || '';
  if (!schema) {
    const res = await client.query('SHOW search_path');
    schema = String(res.rows[0]?.search_path || '').split(',')[0].trim().replace(/"/g, '');
  }
  assertTestSchema(schema);
  return schema;
}

export async function dropTestTables(client: Queryable, schema: string, tables: string[]): Promise<void> {
  assertTestSchema(schema);
  for (const t of tables) {
    if (!SAFE_IDENT.test(t)) throw new Error(`非法表名: ${t}`);
    await client.query(`DROP TABLE IF EXISTS ${schema}.${t} CASCADE`);
  }
}

/** 只清空测试 schema 中存在的表；不存在则跳过，绝不回落到 public */
export async function deleteFromTestTables(client: Queryable, schema: string, tables: string[]): Promise<void> {
  assertTestSchema(schema);
  for (const t of tables) {
    if (!SAFE_IDENT.test(t)) throw new Error(`非法表名: ${t}`);
    const qualified = `${schema}.${t}`;
    const exists = await client.query('SELECT to_regclass($1) AS oid', [qualified]);
    if (!exists.rows[0]?.oid) continue;
    await client.query(`DELETE FROM ${qualified}`);
  }
}
