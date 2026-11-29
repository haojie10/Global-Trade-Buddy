# 统一 Credit 系统、前端推广收敛与买手 UGC 审核闭环实现计划

> **面向 AI 代理的工作者：** 必需子技能：使用 superpowers:executing-plans 逐任务按 TDD 实现此计划。步骤使用复选框（`- [ ]`）语法跟踪进度。

**目标：** 隐藏顶部限时推广横幅与首页方案对比卡片（仅保留专属邀请链接），将全站额度统一重构为双池 Credit 模型（注册 500、邀请双方各 +100、登录免费看报告、首次下载 -10、单客户联系人首次解锁 -5、UGC 补充联系人审核通过 +10 且无限累计），并打通后台联系人审核发点闭环。

**架构：** 新增 `20261129000000_unified_credit_system.sql` 迁移（扩展 `users` 与 `crm_contacts`，新建 `credit_transactions`、`report_downloads`、`report_contact_unlocks`、`crm_contact_contributions`）；抽离 `lib/credit-service.ts` 统一处理并发安全扣减/入账/公共邮箱拦截；改造登录、注册、邀请、报告详情/收藏/下载、联系人查询与解锁 API；新增 UGC 提交与后台审核 API 及 UI；更新 Navbar、首页、报告详情页、联系人弹窗与后台管理页。

**技术栈：** Next.js 14 (Pages Router)、React 18、TypeScript、PostgreSQL (`pg`)、Vitest。

---

## 文件结构与职责清单

### 新增文件
- `supabase/migrations/20261129000000_unified_credit_system.sql`：数据库表结构升级与存量用户 Credits 折算兜底迁移。
- `lib/credit-service.ts`：Credit 规则常量、公共免费邮箱黑名单与校验、`getUserCredits`、`deductCredits`、`grantCredits`、`InsufficientCreditsError`。
- `pages/api/reports/[id]/unlock-contacts.ts`：消耗 5 Credits 解锁指定报告全部客户联系人的事务 API（已解锁/管理员免扣）。
- `pages/api/contacts/contribute.ts`：普通用户向指定报告补充采购联系人的提交 API（姓名+企业邮箱必填，公共邮箱强拦截，防重复提交）。
- `pages/api/admin/contacts/contributions.ts`：管理员分页查询 UGC 联系人提交列表与状态计数 API。
- `pages/api/admin/contacts/review.ts`：管理员审核通过（入库 `crm_contacts` + 原子发放 +10 Credits）或驳回 API。
- `tests/credit-service.test.ts`：Credit 引擎、双池扣减优先级、并发防超扣、公共邮箱拦截与老用户迁移单测。
- `tests/contacts-unlock-and-ugc.test.ts`：联系人未解锁脱敏保护、解锁扣 5 点与复看免费、UGC 提交拦截与去重、管理员审核通过入库发点与防重审集成测试。

### 修改文件
- `tests/helpers/db-test-helper.ts`：自动补跑 `20261129000000_unified_credit_system.sql` 迁移、清空新增表、`createTestUser` 支持 `permanentCredits` / `subscriptionCredits`。
- `lib/ssr-auth.ts`：读取并返回 `credits`（`permanent_credits + subscription_credits`），兼容保留旧字段，移除旧 Pro 自动重置 `free_quota = 50` 逻辑。
- `lib/crm-service.ts`：查询与返回增加 `social_wechat` 字段，暴露按报告 ID 获取主企业名称与官网域名辅助方法。
- `pages/api/auth/signup.ts`：注册赠送 500 `permanent_credits` 并记 `signup_bonus` 流水。
- `pages/api/auth/login.ts`、`pages/api/auth/me.ts`：返回 `credits` 字段。
- `pages/api/user/invite.ts`：邀请成功后调用 `grantCredits` 给双方各发 +100 Credits。
- `pages/api/user/report-detail.ts`、`pages/api/user/favorite.ts`、`pages/api/user/unlock-action.ts`：登录即免费在线阅读、收藏取消旧 `unlocks` 限制、旧 unlock 接口改为 0 Credit 兼容。
- `pages/api/user/report-download.ts`：改为登录即下载，首次扣 10 Credits 并记录 `report_downloads`，复下免费，响应头回传扣费与最新余额。
- `pages/api/reports/[id]/contacts.ts`：未登录/未解锁仅返回 `count` 与元信息，隐藏明文联系人列表；已解锁/管理员返回完整列表（含 `social_wechat`）。
- `pages/api/admin/users/index.ts`、`pages/api/admin/users/update.ts`、`pages/admin/users.tsx`：后台查看与调整用户 Credits。
- `pages/api/admin/contacts/index.ts`、`pages/admin/contacts/index.tsx`：后台新增「待审核提交」Tab 与审核操作。
- `components/Navbar.tsx`：默认隐藏 `PromotionalBanner`，统一显示 `⚡ {credits} Credits`。
- `components/MembershipTiersSection.tsx`、`pages/index.tsx`：默认隐藏三档方案对比卡片与大标题，仅保留「你的专属邀请链接」（+100 Credits 文案）。
- `components/ReportContactsModal.tsx`、`pages/reports/[id].tsx`：支持登录免费畅读、下载扣 10 / 复下免费、联系人锁定态解锁扣 5 / 复看免费、以及「补充采购联系人（审核通过得 10 Credits）」提交表单。
- `pages/reports/index.tsx`、`pages/my-graph.tsx`、`pages/news/index.tsx`、`pages/news/[id].tsx`、`pages/wiki/index.tsx`、`pages/wiki/[slug].tsx`：传递统一 `credits` 给 `Navbar`。
- `tests/report-download.test.ts`、`tests/invite-tiers.test.ts`、`tests/favorite-unlock.test.ts`、`tests/membership-e2e.test.ts`、`tests/membership-tiers.test.ts`、`tests/user-workflow.test.ts`、`tests/wiki-geo-ssr.test.ts`、`tests/frontend-render.test.ts`：更新测试断言匹配新 Credit 规则。
- `docs/REQUIREMENTS.md`：同步更新统一 Credit 规则与最新上线模块状态。

---

## 分步执行清单

- [ ] **任务 1：数据库迁移与测试工具适配**
  - 创建 `supabase/migrations/20261129000000_unified_credit_system.sql`
  - 更新 `tests/helpers/db-test-helper.ts`
- [ ] **任务 2：TDD 开发 `lib/credit-service.ts`**
  - 先写 `tests/credit-service.test.ts`，运行验证失败 → 实现 `lib/credit-service.ts` → 运行验证通过
- [ ] **任务 3：改造鉴权、注册、登录、邀请与免费在线阅读/收藏/下载 API**
  - 修改 `lib/ssr-auth.ts`、`pages/api/auth/signup.ts`、`login.ts`、`me.ts`、`pages/api/user/invite.ts`、`report-detail.ts`、`favorite.ts`、`unlock-action.ts`、`report-download.ts`
  - 更新并运行相关 Vitest 测试用例验证通过
- [ ] **任务 4：TDD 开发联系人脱敏解锁、UGC 提交与后台审核 API**
  - 更新 `lib/crm-service.ts`、`pages/api/reports/[id]/contacts.ts`
  - 创建 `pages/api/reports/[id]/unlock-contacts.ts`、`pages/api/contacts/contribute.ts`、`pages/api/admin/contacts/contributions.ts`、`pages/api/admin/contacts/review.ts`
  - 编写并运行 `tests/contacts-unlock-and-ugc.test.ts` 验证通过
- [ ] **任务 5：改造全站前端展示、报告详情页、联系人弹窗与后台管理页面**
  - 修改 `components/Navbar.tsx`、`components/MembershipTiersSection.tsx`、`pages/index.tsx`、所有传参给 `Navbar` 的页面
  - 修改 `components/ReportContactsModal.tsx`、`pages/reports/[id].tsx`
  - 修改 `pages/admin/contacts/index.tsx`、`pages/admin/users.tsx`、`pages/api/admin/users/index.ts`、`pages/api/admin/users/update.ts`
- [ ] **任务 6：文档同步、全量测试与生产构建验证**
  - 更新 `docs/REQUIREMENTS.md`
  - 运行全量 `npx vitest run` 与 `npm run build`，确保零报错、零失败
