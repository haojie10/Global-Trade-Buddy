# Agent Key 分级与投稿审核流 实现计划

> **面向 AI 代理的工作者：** 必需子技能：使用 superpowers:subagent-driven-development（推荐）或 superpowers:executing-plans 逐任务实现此计划。步骤使用复选框（`- [ ]`）语法来跟踪进度。

**目标：** 将 GlobalTradeBuddy 的单一 `AGENT_API_KEY` 拆分为「主 Key（`master`）」与「共享投稿 Key（`contributor`）」两级权限，为投稿构建独立的 `report_submissions` 待审核队列与后台审核页面，并让 `haojie10/Skills` 技能仓库在不包含主 Key 的前提下实现团队成员零配置投稿。

**架构：** 后端新增 `lib/agent-auth.ts` 统一鉴权与防呆，替换 9 个 `/api/agent/*` 接口分散的校验逻辑；从 `publish.ts` 抽取 `lib/report-publisher.ts` 供主 Key 直发与后台审核共用；投稿 Key 调用 `/api/agent/publish` 时落入新表 `report_submissions`（返回 `202 pending_review`），管理员在 `pages/admin/submissions.tsx` 审核后上线。技能脚本按 `--key` → `GTB_API_KEY` → `AGENT_API_KEY` → 内置共享投稿 Key 优先级读取。

**技术栈：** Next.js (Pages Router), TypeScript, PostgreSQL (`pg`), Vitest, Python 3 (`urllib.request`), Node.js

---

## 文件结构总览

| 文件路径 | 职责 |
|---|---|
| `lib/agent-auth.ts`（新建） | 统一提取请求头 Key、恒定时间比对、返回 `'master' \| 'contributor' \| null` 及中间件拦截 |
| `supabase/migrations/20261222000000_report_submissions.sql`（新建） | 创建 `report_submissions` 待审核表及索引 |
| `lib/report-publisher.ts`（新建） | 从 `pages/api/agent/publish.ts` 抽取报告发布核心事务逻辑 `publishReport()` |
| `pages/api/agent/publish.ts`（修改） | 接入 `requireAgentRole`，`contributor` 分流至 `report_submissions`（含防刷上限与禁覆盖），`master` 调用 `publishReport()` |
| `pages/api/agent/reports.ts`（修改） | 接入 `resolveAgentRole`（允许 `master` 与 `contributor`，移除 URL Query 传 Key 与硬编码兜底） |
| `pages/api/agent/tasks/claim.ts`, `complete.ts`, `fail.ts`（修改） | 接入 `requireAgentRole(..., ['master'])` |
| `pages/api/agent/custom-requests.ts`, `publish-custom-report.ts`, `wiki.ts`, `heal-competitors.ts`（修改） | 接入 `requireAgentRole(..., ['master'])`，移除 URL Query 传 Key 与硬编码兜底 |
| `pages/api/admin/submissions/index.ts`, `[id].ts`, `review.ts`（新建） | 管理员查询、预览、通过/拒绝投稿接口 |
| `pages/admin/submissions.tsx`, `components/admin/AdminLayout.tsx`（新建/修改） | 后台投稿审核页（含重复检测、`iframe srcDoc` 安全预览）与侧边栏导航入口 |
| `bin/agent-poll-custom-requests.js`, `bin/publish-via-agent.js`, `bin/run_research_worker.py`, `bin/check_report.py`（修改） | 清理旧默认值，改为请求头传 Key |
| `C:\Users\066\.gemini\config\skills\...`（修改） | 技能脚本优先读 `GTB_API_KEY`/`AGENT_API_KEY`，默认回落共享投稿 Key，适配 `202 pending_review` 响应 |
| `tests/agent-auth.test.ts`, `tests/submissions-api.test.ts`（新建） | 鉴权分级、权限矩阵、投稿分流与审核流单测 |

---

### 任务 1：统一 Agent 鉴权模块 `lib/agent-auth.ts`

**文件：**
- 创建：`lib/agent-auth.ts`
- 测试：`tests/agent-auth.test.ts`

- [ ] **步骤 1：编写失败测试 `tests/agent-auth.test.ts`**

覆盖：
1. `resolveAgentRole` 识别 `master`（`Authorization: Bearer`、`x-agent-key`、`x-agent-api-key`）；
2. `resolveAgentRole` 识别 `contributor`；
3. 拒绝仅通过 URL query（`?apiKey=` / `?agent_key=`）传 Key；
4. 生产环境下 `AGENT_API_KEY` 缺失、等于 `automation_agent_secret`、或与 `CONTRIBUTOR_API_KEY` 相同时返回 `null`；
5. `requireAgentRole` 对无效 Key 返回 `401`，对角色不匹配返回 `403`。

- [ ] **步骤 2：运行测试确认失败**

运行：`./node_modules/.bin/vitest.cmd run tests/agent-auth.test.ts`
预期：FAIL，提示找不到 `../lib/agent-auth`。

- [ ] **步骤 3：实现 `lib/agent-auth.ts`**

```ts
import type { NextApiRequest, NextApiResponse } from 'next';
import crypto from 'crypto';

export type AgentRole = 'master' | 'contributor';

const DEV_FALLBACK_MASTER_KEY = 'automation_agent_secret';

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function extractAgentToken(req: NextApiRequest): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }
  const headerKey = req.headers['x-agent-key'] ?? req.headers['x-agent-api-key'];
  if (typeof headerKey === 'string' && headerKey.trim()) {
    return headerKey.trim();
  }
  if (Array.isArray(headerKey) && headerKey[0]?.trim()) {
    return headerKey[0].trim();
  }
  return null;
}

export function resolveAgentRole(req: NextApiRequest): AgentRole | null {
  const isProd = process.env.NODE_ENV === 'production';
  const envMaster = process.env.AGENT_API_KEY?.trim() || '';
  const envContrib = process.env.CONTRIBUTOR_API_KEY?.trim() || '';

  if (isProd) {
    if (!envMaster || envMaster === DEV_FALLBACK_MASTER_KEY) {
      console.error('FATAL: 生产环境 AGENT_API_KEY 未配置或仍为不安全默认值');
      return null;
    }
    if (envContrib && envContrib === envMaster) {
      console.error('FATAL: 生产环境 CONTRIBUTOR_API_KEY 不得与 AGENT_API_KEY 相同');
      return null;
    }
  }

  const token = extractAgentToken(req);
  if (!token) return null;

  const expectedMaster = isProd ? envMaster : (envMaster || DEV_FALLBACK_MASTER_KEY);
  if (expectedMaster && safeEqual(token, expectedMaster)) {
    return 'master';
  }
  if (!isProd && safeEqual(token, DEV_FALLBACK_MASTER_KEY)) {
    return 'master';
  }

  if (envContrib && safeEqual(token, envContrib)) {
    return 'contributor';
  }

  return null;
}

export function requireAgentRole(
  req: NextApiRequest,
  res: NextApiResponse,
  allowedRoles: AgentRole[]
): AgentRole | null {
  const role = resolveAgentRole(req);
  if (!role) {
    res.status(401).json({ error: 'Unauthorized: Invalid Agent API Key' });
    return null;
  }
  if (!allowedRoles.includes(role)) {
    res.status(403).json({ error: 'Forbidden: 当前密钥无权访问该接口' });
    return null;
  }
  return role;
}
```

- [ ] **步骤 4：运行测试验证通过**

运行：`./node_modules/.bin/vitest.cmd run tests/agent-auth.test.ts`
预期：PASS。

---

### 任务 2：替换 8 个非发布 `/api/agent/*` 接口的鉴权逻辑

**文件：**
- 修改：`pages/api/agent/reports.ts`
- 修改：`pages/api/agent/tasks/claim.ts`, `complete.ts`, `fail.ts`
- 修改：`pages/api/agent/custom-requests.ts`, `publish-custom-report.ts`, `wiki.ts`, `heal-competitors.ts`

- [ ] **步骤 1：更新 `pages/api/agent/reports.ts`**

将第 6 行及第 47-57 行替换为调用 `resolveAgentRole(req)`（允许 `master` 与 `contributor`），未命中时再 fallback 到 `getSession(req)`。移除 `apiKeyQuery` 放行和硬编码 `'automation_agent_secret'`。

- [ ] **步骤 2：更新其余 7 个仅限 `master` 的接口**

将 `claim.ts`、`complete.ts`、`fail.ts`、`custom-requests.ts`、`publish-custom-report.ts`、`wiki.ts`、`heal-competitors.ts` 的校验统一替换为：
```ts
const role = requireAgentRole(req, res, ['master']);
if (!role) return;
```
移除 `custom-requests.ts` 中的 `req.query.agent_key` 校验与 `publish-custom-report.ts` 中的 `'automation_agent_secret'` 硬编码。

- [ ] **步骤 3：在 `tests/agent-auth.test.ts` 补充关键接口权限矩阵测试**

验证 `contributor` 调用 `claim` / `custom-requests` / `publish-custom-report` / `wiki` 时返回 `403`，调用 `reports` 时不被 401/403 拦截。

---

### 任务 3：数据库迁移 `report_submissions` 与抽取 `lib/report-publisher.ts`

**文件：**
- 创建：`supabase/migrations/20261222000000_report_submissions.sql`
- 创建：`lib/report-publisher.ts`
- 修改：`pages/api/agent/publish.ts`
- 修改：`tests/helpers/db-test-helper.ts`（在自动建表检测中补充 `report_submissions`）

- [ ] **步骤 1：编写迁移文件 `supabase/migrations/20261222000000_report_submissions.sql`**

```sql
CREATE TABLE IF NOT EXISTS report_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title VARCHAR(255) NOT NULL,
  summary TEXT,
  category VARCHAR(50) NOT NULL DEFAULT 'customer',
  company_name VARCHAR(255),
  content_html TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  submitter VARCHAR(100),
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  review_note TEXT,
  reviewed_at TIMESTAMP WITH TIME ZONE,
  report_id UUID REFERENCES reports(id) ON DELETE SET NULL,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_report_submissions_status_created
  ON report_submissions(status, created_at DESC);
```

- [ ] **步骤 2：从 `pages/api/agent/publish.ts` 抽取 `publishReport(dbClient, body)` 到 `lib/report-publisher.ts`**

保持事务、实体归一化、去重覆盖、关系图谱计算、竞品裂变、孤儿图片清理等全部既有行为完全不变，返回 `{ id: string, type: 'report', ignoredCategories: string[] }`。

- [ ] **步骤 3：修改 `pages/api/agent/publish.ts`**

1. 使用 `requireAgentRole(req, res, ['master', 'contributor'])`。
2. 当 `role === 'contributor'` 时：
   - 仅允许 `type === 'report'`，否则返回 `403`；
   - 丢弃 `target_report_id` / `targetReportId`；
   - 查询 `SELECT COUNT(*)::int AS cnt FROM report_submissions WHERE status = 'pending'`，若 `>= 100` 返回 `429`；
   - 从 `contentHtml` 提取 `company_name`（及 `submitter` 取 `req.body.submitter` 截断 100 字符），插入 `report_submissions`；
   - 返回 `202`：`{ success: true, status: 'pending_review', submissionId }`。
3. 当 `role === 'master'` 且 `type === 'report'` 时，调用 `publishReport(dbClient, req.body)`，保持原有 `200` 响应不变。

---

### 任务 4：管理员投稿审核接口与后台页面

**文件：**
- 创建：`pages/api/admin/submissions/index.ts`（`GET`，按 `status` 筛选列表，不返回 `content_html`）
- 创建：`pages/api/admin/submissions/[id].ts`（`GET`，返回单条含 `content_html`）
- 创建：`pages/api/admin/submissions/review.ts`（`POST`，`{ id, action: 'approve' | 'reject', reviewNote? }`）
- 创建：`pages/admin/submissions.tsx`
- 修改：`components/admin/AdminLayout.tsx`（侧边栏增加 `📥 投稿审核` 入口）
- 测试：`tests/submissions-api.test.ts`

- [ ] **步骤 1：实现审核 API 路由**

三个接口均先调用 `requireAdmin(req)`，未授权返回 `403`。
`review.ts` 在事务中执行 `SELECT * FROM report_submissions WHERE id = $1 FOR UPDATE`：
- 仅 `status === 'pending'` 允许操作，否则返回 `409`；
- `action === 'reject'`：更新 `status = 'rejected'`, `review_note`, `reviewed_at = NOW()`；
- `action === 'approve'`：组装 `{ type: 'report', title, summary, contentHtml, ...payload }`（确保不带 `target_report_id` 或由管理员在后台先查重后确认）调用 `publishReport(dbClient, ...)`，更新 `status = 'approved'`, `report_id`, `reviewed_at = NOW()`，提交事务后按需触发竞品裂变与孤儿图清理。

- [ ] **步骤 2：实现后台页面 `pages/admin/submissions.tsx` 与导航入口**

列表展示待审核/已通过/已拒绝投稿，点击详情时调用 `/api/admin/submissions/[id]` 并用 `<iframe srcDoc={contentHtml} sandbox="allow-scripts" />` 安全预览，同时调用 `/api/admin/reports/check-duplicate` 提示是否已存在同名企业报告（避免误覆盖）。

- [ ] **步骤 3：编写并运行 `tests/submissions-api.test.ts`**

测试投稿写入、上限拦截、非管理员 403、审核通过落库与审核拒绝无残留。

---

### 任务 5：平台 `bin/` 脚本与 `haojie10/Skills` 仓库改造

**文件：**
- 修改：`bin/agent-poll-custom-requests.js`, `bin/publish-via-agent.js`, `bin/run_research_worker.py`, `bin/check_report.py`
- 修改：`C:\Users\066\.gemini\config\skills\company-insight-pro\scripts\build_report.py`, `publish_report.py`, `check_report.py`, `SKILL.md`
- 修改：`C:\Users\066\.gemini\config\skills\category-insight\scripts\publish_report.py`, `link_channel_reports.py`（解决合并冲突后修改）
- 修改：`C:\Users\066\.gemini\config\skills\.gitignore`（补充 `.env`）

- [ ] **步骤 1：更新 `bin/` 脚本**

去掉 `automation_agent_secret` 默认值，改为读取环境变量 `GTB_API_KEY` 或 `AGENT_API_KEY`；`bin/agent-poll-custom-requests.js` 改为 `x-agent-key` 请求头传参（不再拼在 URL query）。

- [ ] **步骤 2：更新 `company-insight-pro` 脚本（保留 12-20~21 查重与分级挂链优化）**

1. 统一密钥读取：`--key` → `os.environ.get('GTB_API_KEY')` → `os.environ.get('AGENT_API_KEY')` → `.env` 中的 `GTB_API_KEY`/`AGENT_API_KEY` → **共享投稿 Key 常量**（不含任何主 Key）。
2. `publish_report.py` 识别 HTTP 202 / `status == 'pending_review'`，返回 `(True, f"submission:{submission_id}")` 并打印提示；`build_report.py` 在收到 `submission:` 前缀时跳过 `complete_task`。
3. `SKILL.md` 移除 `automation_agent_secret`，认领示例改为读取 `$env:GTB_API_KEY` 并注明仅限管理员主 Key。

- [ ] **步骤 3：清理 `category-insight` 冲突并更新密钥读取**

先向用户确认 `category-insight/SKILL.md` 与 `publish_report.py` 的冲突保留策略，解决后同步改用统一密钥优先级与请求头传参。

---

### 任务 6：全量验证、线上迁移与密钥轮换上线

- [ ] **步骤 1：本地运行 `npm run build` 与 `vitest` 测试**
- [ ] **步骤 2：提示用户在服务器执行 `20261222000000_report_submissions.sql` 迁移、生成新 `AGENT_API_KEY` 与 `CONTRIBUTOR_API_KEY` 写入服务器 `.env` 并重启 PM2**
- [ ] **步骤 3：线上端到端验证（旧 Key 401、投稿 Key 202/403、后台审核通过、主 Key 直发）**
