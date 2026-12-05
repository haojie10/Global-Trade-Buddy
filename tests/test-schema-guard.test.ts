import { describe, it, expect, vi } from 'vitest';
import { resolveTestSchema, deleteFromTestTables, dropTestTables } from './helpers/test-schema-guard';

const fakeClient = (searchPath = '"$user", public', existing: string[] = []) => {
  const calls: string[] = [];
  return {
    calls,
    query: vi.fn(async (sql: string, params?: any[]) => {
      calls.push(sql);
      if (sql.startsWith('SHOW search_path')) return { rows: [{ search_path: searchPath }] };
      if (sql.includes('to_regclass')) return { rows: [{ oid: existing.includes(params![0]) ? 1 : null }] };
      return { rows: [] };
    }),
  };
};

describe('resolveTestSchema — 防止测试误操作生产 public schema', () => {
  it('从连接串 search_path 参数解析测试 schema', async () => {
    const c = fakeClient();
    await expect(resolveTestSchema(c, 'postgres://x/db?options=-csearch_path%3Dtest_schema%2Cpublic')).resolves.toBe('test_schema');
  });

  it('连接串未指定时读取 SHOW search_path 第一项', async () => {
    await expect(resolveTestSchema(fakeClient('test_x, public'), 'postgres://x/db')).resolves.toBe('test_x');
  });

  it.each([
    ['public', 'postgres://x/db?options=-csearch_path%3Dpublic'],
    ['$user 默认路径', 'postgres://x/db'],
    ['不含 test 的 schema', 'postgres://x/db?options=-csearch_path%3Dprod'],
  ])('拒绝 %s', async (_label, url) => {
    await expect(resolveTestSchema(fakeClient(), url)).rejects.toThrow('数据安全强拦截');
  });
});

describe('带 schema 前缀的清理操作', () => {
  it('DELETE 只作用于测试 schema 中存在的表，不存在的表跳过（不会回落到 public）', async () => {
    const c = fakeClient('test_schema', ['test_schema.users']);
    await deleteFromTestTables(c, 'test_schema', ['users', 'page_views']);
    const deletes = c.calls.filter(s => s.startsWith('DELETE'));
    expect(deletes).toEqual(['DELETE FROM test_schema.users']);
  });

  it('DROP TABLE 使用 schema 限定名', async () => {
    const c = fakeClient();
    await dropTestTables(c, 'test_schema', ['crm_contacts']);
    expect(c.calls).toContain('DROP TABLE IF EXISTS test_schema.crm_contacts CASCADE');
  });

  it('非测试 schema 直接拒绝执行清理', async () => {
    const c = fakeClient();
    await expect(deleteFromTestTables(c, 'public', ['users'])).rejects.toThrow('数据安全强拦截');
    await expect(dropTestTables(c, 'public', ['users'])).rejects.toThrow('数据安全强拦截');
    expect(c.calls).toEqual([]);
  });
});
