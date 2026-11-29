# 统一 Credit 系统、前端推广收敛与买手 UGC 审核闭环设计规格

> **日期**：2026-11-29  
> **状态**：已确认设计（方案 A：双池 Credit + 流水与解锁审计表）  
> **关联文档**：[REQUIREMENTS.md](../../REQUIREMENTS.md) · [ARCHITECTURE.md](../../../ARCHITECTURE.md)

---

## 一、背景与目标

将 GlobalTradeBuddy 原先割裂的「报告解锁次数（`free_quota`）」与「报告下载次数（`download_quota`）」统一升级为一套 **Credit 点数体系**，同时阶段性收敛前端的商业化推广横幅与会员方案卡片展示（仅隐藏入口，保留底层架构与扩展开关，以便后续平滑恢复会员分层收费），并打通「普通用户向客户报告补充采购联系人 → 管理员审核入库 → 奖励 Credit」的 UGC 数据飞轮。

---

## 二、核心业务规则共识

| 业务动作 | 规则与 Credits 变动 | 备注与防重 |
| :--- | :---: | :--- |
| **新用户注册** | **+500 Credits** | 入 `permanent_credits`，记 `signup_bonus` 流水 |
| **老用户存量迁移** | `GREATEST(500, download_quota × 10 + free_quota × 5)` | 慷慨兜底迁移，确保不低于 500 Credits |
| **邀请好友成功** | **双方各 +100 Credits** | 邀请人与被邀请人各入 `permanent_credits` +100，防重复绑定 |
| **在线阅读深度报告** | **0 Credit（免费）** | 需登录账号；未登录仅展示摘要并引导登录；登录即可直接在线阅读全文、收藏入图谱、记录笔记 |
| **下载离线 HTML 报告** | **-10 Credits** | 需登录；按 `(user_id, report_id)` 首次下载扣 10 点，之后同账号重复下载该报告免费；`admin` 免扣 |
| **查看客户采购联系人** | **-5 Credits** | 需登录；按 `(user_id, report_id)` 首次解锁该客户全部联系人扣 5 点，之后同账号永久免费复看；未解锁前 API 仅返回联系人总数 `count`，绝不泄露明文邮箱/电话；`admin` 免扣 |
| **UGC 补充联系人奖励** | **+10 Credits / 条（审核通过后）** | 需登录；姓名 + 企业邮箱必填，电话/WhatsApp/微信/LinkedIn/职位/部门/备注选填；**强拦截公共免费邮箱**；待管理员审核通过后写入 `crm_contacts` 并给提交者发放 +10 Credits，**无上限可不断累计** |

---

## 三、前端展示收敛（隐藏入口，保留扩展能力）

1. **隐藏顶部「限时推广特权」横幅**：
   - `components/Navbar.tsx` 中 `hidePromotionalBanner` 默认值改为 `true`（保留 `components/PromotionalBanner.tsx` 不删除）。
   - 移除 `Navbar.tsx` 未登录态按钮的旧推广文案，更新为「注册送 500 Credits」简洁提示。
   - `Navbar.tsx`（PC 端与移动端抽屉）余额统一展示为 **`⚡ {credits} Credits`**，不再拆分为“解锁次 / 下载份”。
2. **首页移除「选择适合您出海业务的方案」卡片，只保留「你的专属链接」**：
   - `components/MembershipTiersSection.tsx` 新增可选属性 `showTierCards?: boolean`（默认 `false`）。当 `showTierCards === false` 时，不渲染“选择适合您出海业务的方案”大标题及免费版/专业版/企业版三档卡片，仅渲染简洁的**「你的专属邀请链接」**模块（已登录展示专属链接、复制按钮及「每成功邀请 1 位好友，双方各得 +100 Credits」提示；未登录展示「注册即送 500 Credits，邀请好友双方各得 +100 Credits」引导按钮）。
   - `pages/index.tsx` 右侧悬浮第 4 幕指示器标签更新为 `邀请好友与开启之旅`。
   - 原三档卡片代码和数据库 `member_type` 字段完整保留，后续开启商业化收费时仅需调整开关即可恢复。

---

## 四、数据库设计（Migration `20261129000000_unified_credit_system.sql`）

### 1. `users` 表扩展
- `permanent_credits INT NOT NULL DEFAULT 500 CHECK (permanent_credits >= 0)`
- `subscription_credits INT NOT NULL DEFAULT 0 CHECK (subscription_credits >= 0)`
- 存量迁移 SQL：
  ```sql
  UPDATE users
  SET permanent_credits = GREATEST(500, COALESCE(download_quota, 0) * 10 + COALESCE(free_quota, 0) * 5)
  WHERE permanent_credits IS NULL OR permanent_credits = 500;
  ```
  *(注：新增列时先以 `DEFAULT NULL` 添加，再执行回填，再设 `DEFAULT 500 NOT NULL`，确保已存在用户的历史额度 100% 按公式精确折算且保底 500，同时新注册用户默认 500。)*

### 2. `crm_contacts` 表扩展
- 新增 `social_wechat VARCHAR(100)`（支持用户提交与前台展示采购联系人微信号）。

### 3. `credit_transactions`（全站 Credit 收支流水表）
```sql
CREATE TABLE IF NOT EXISTS credit_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta INT NOT NULL,
  balance_after INT NOT NULL,
  tx_type VARCHAR(40) NOT NULL CHECK (
    tx_type IN (
      'signup_bonus',
      'invite_bonus',
      'report_download',
      'contact_unlock',
      'contact_contribution',
      'admin_adjust'
    )
  ),
  ref_id TEXT,
  description TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_credit_tx_user_created ON credit_transactions (user_id, created_at DESC);
```

### 4. `report_downloads`（报告离线下载权益表）
```sql
CREATE TABLE IF NOT EXISTS report_downloads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  credits_spent INT NOT NULL DEFAULT 10,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  UNIQUE(user_id, report_id)
);
```

### 5. `report_contact_unlocks`（报告客户联系人解锁表）
```sql
CREATE TABLE IF NOT EXISTS report_contact_unlocks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  credits_spent INT NOT NULL DEFAULT 5,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  UNIQUE(user_id, report_id)
);
```

### 6. `crm_contact_contributions`（UGC 采购联系人提交审核表）
```sql
CREATE TABLE IF NOT EXISTS crm_contact_contributions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  submitted_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_name TEXT NOT NULL,
  website_domain VARCHAR(255),
  contact_name VARCHAR(255) NOT NULL,
  email VARCHAR(255) NOT NULL,
  email_domain VARCHAR(255),
  job_title VARCHAR(255),
  department VARCHAR(100),
  phone VARCHAR(100),
  social_whatsapp VARCHAR(100),
  social_wechat VARCHAR(100),
  social_linkedin TEXT,
  notes TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reward_credits INT NOT NULL DEFAULT 10,
  reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMP WITH TIME ZONE,
  review_note TEXT,
  crm_contact_id INT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_contrib_status_created ON crm_contact_contributions (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_contrib_report_id ON crm_contact_contributions (report_id);
CREATE INDEX IF NOT EXISTS idx_contrib_email_lower ON crm_contact_contributions (LOWER(email));
```

---

## 五、核心服务与 API 接口设计

### 1. 统一 Credit 服务（`lib/credit-service.ts`）
- 常量：`CREDIT_RULES = { SIGNUP_BONUS: 500, INVITE_BONUS: 100, REPORT_DOWNLOAD_COST: 10, CONTACT_UNLOCK_COST: 5, CONTACT_CONTRIBUTION_REWARD: 10 }`
- `PUBLIC_EMAIL_DOMAINS` 公共免费邮箱域名黑名单（含 `gmail.com`, `googlemail.com`, `yahoo.com`, `yahoo.co.jp`, `yahoo.co.uk`, `hotmail.com`, `outlook.com`, `live.com`, `msn.com`, `icloud.com`, `me.com`, `mac.com`, `qq.com`, `foxmail.com`, `163.com`, `126.com`, `yeah.net`, `sina.com`, `sina.cn`, `sohu.com`, `aliyun.com`, `139.com`, `189.cn`, `aol.com`, `protonmail.com`, `proton.me`, `gmx.com`, `gmx.de`, `mail.com`, `yandex.com`, `yandex.ru`, `zoho.com`, `mail.ru`, `naver.com`, `daum.net` 等）及 `isPublicEmailDomain(email)` 校验函数。
- `getUserCredits(dbClient, userId)`：查询 `subscription_credits`、`permanent_credits` 与合并 `totalCredits`。
- `deductCredits(dbClient, { userId, amount, txType, refId, description })`：行锁 `FOR UPDATE`，优先扣 `subscription_credits`，不足部分扣 `permanent_credits`；余额不足抛出 `InsufficientCreditsError`（状态码 402/400）；写入 `credit_transactions`。
- `grantCredits(dbClient, { userId, amount, txType, refId, description })`：行锁 `FOR UPDATE`，增加 `permanent_credits`；写入 `credit_transactions`。

### 2. 登录、注册、SSR 鉴权与邀请接口
- `lib/ssr-auth.ts`：查询 `permanent_credits, subscription_credits`，返回 `credits`（总余额），同步兼容 `freeQuota` / `downloadQuota` 避免无关页面崩溃，移除旧 Pro 自动重置 `free_quota = 50` 逻辑。
- `pages/api/auth/signup.ts`：新用户默认写入 `permanent_credits = 500, subscription_credits = 0`，并写一条 `signup_bonus` 流水。
- `pages/api/auth/login.ts`、`pages/api/auth/me.ts`：返回 `credits` 总余额（同时保留旧字段兼容）。
- `pages/api/user/invite.ts`：事务内校验防重后，调用 `grantCredits` 给 `referrerId` 和 `inviteeId` 各加 **+100 Credits**（`txType: 'invite_bonus'`）。

### 3. 报告免费阅读、收藏与付费下载
- `pages/reports/[id].tsx` & `pages/api/user/report-detail.ts`：
  - `userId` 存在即 `isUnlocked = true`，直接返回完整 `content_html`；未登录 `isUnlocked = false`，仅返回 `summary`。
  - SSR 同时查询该用户是否已下载该报告（`hasDownloaded`）与是否已解锁该报告联系人（`contactsUnlocked`）。
- `pages/api/user/favorite.ts`：移除普通用户收藏前必须查 `unlocks` 表的限制，登录即可收藏加入个人图谱。
- `pages/api/user/unlock-action.ts`：兼容旧入口（若外部仍调用），改为 0 Credit 免费写入 `unlocks`/`favorites` 并返回正文，不再扣减额度。
- `pages/api/user/report-download.ts`：
  - 需登录，取消必须先解锁的校验。
  - 若 `role === 'admin'` 或 `report_downloads` 已存在 `(user_id, report_id)`，直接返回 HTML 文件（响应头 `X-Credits-Charged: 0`）。
  - 否则事务内调用 `deductCredits(10, 'report_download')` 并插入 `report_downloads`，返回 HTML 文件（响应头 `X-Credits-Charged: 10`、`X-Credits-Remaining: <余额>`）。

### 4. 客户联系人脱敏、解锁（5 Credits）与 UGC 补充提交
- `GET /api/reports/[id]/contacts`：
  - 查询当前登录态与该报告联系人列表。
  - 若 `role === 'admin'` 或 `report_contact_unlocks` 中已有 `(user_id, report_id)`：返回 `isUnlocked: true` + 完整脱去 `source_session` 的联系人列表（含 `social_wechat`）。
  - 否则（未登录或未解锁）：返回 `isUnlocked: false`、`count`、`companyName`、`websiteDomain`、`unlockCost: 5`、`contacts: []`（服务端严格不吐出邮箱/电话明文）。
  - 同时支持 `id === 'test-demo'` 沙盒逻辑（仅非生产环境）。
- `POST /api/reports/[id]/unlock-contacts`：
  - 需登录；若为 `admin` 或已存在 `report_contact_unlocks` 记录，直接幂等返回完整联系人与 `charged: 0`。
  - 否则事务内确认该报告至少有 1 位联系人，扣 **5 Credits**（`txType: 'contact_unlock'`），插入 `report_contact_unlocks`，返回完整联系人列表与最新余额 `remainingCredits`。
- `POST /api/contacts/contribute`：
  - 需登录；参数：`reportId`、`contactName`（必填）、`email`（必填）、`jobTitle`、`department`、`phone`、`socialWhatsapp`、`socialWechat`、`socialLinkedin`、`notes`（均选填）。
  - 严格校验：
    1. 姓名非空、邮箱格式合法。
    2. `isPublicEmailDomain(email)` 为真时直接返回 `400`（拦截常见公共免费邮箱，提示“请填写企业官方邮箱，不支持个人免费邮箱”）。
    3. 报告必须存在；自动提取报告对应的 `company_name` 与 `website_domain`（复用 `lib/crm-service.ts` 逻辑）。
    4. 去重：若 `crm_contacts` 中已存在相同邮箱（忽略大小写），或 `crm_contact_contributions` 中已存在同邮箱 `pending` 记录，返回 `409` 明确提示。
  - 入库 `crm_contact_contributions`（状态 `pending`），返回提交成功与审核奖励说明。

### 5. 后台管理与管理员审核闭环
- `GET /api/admin/contacts/contributions`（`requireAdmin`）：分页拉取贡献记录（支持 `status` 筛选：`pending | approved | rejected | all`），联表返回报告标题、提交者邮箱/昵称，以及各状态统计数量（供前端角标展示）。
- `POST /api/admin/contacts/review`（`requireAdmin`）：参数 `{ contributionId, action: 'approve' | 'reject', reviewNote? }`。
  - 事务内 `SELECT ... FROM crm_contact_contributions WHERE id = $1 FOR UPDATE`。
  - 若当前状态不是 `pending`，直接返回 `409`（防止重复审核、重复发点）。
  - **`approve`**：
    1. 将联系人写入 `crm_contacts`（含 `email`, `company_name`, `clean_company_name`, `website_domain`, `email_domain`, `contact_name`, `job_title`, `department`, `phone`, `social_whatsapp`, `social_wechat`, `social_linkedin`, `notes`, `verify_status = 'valid'`, `last_verified_at = NOW()`, `verify_provider = 'admin_review'`，`ON CONFLICT (email)` 则更新补全信息并返回 `id`）。
    2. 调用 `grantCredits` 给 `submitted_by` 发放 **+10 Credits**（`txType: 'contact_contribution'`，`refId: contributionId`），无累计上限。
    3. 更新 `crm_contact_contributions`：`status = 'approved'`, `reviewed_by`, `reviewed_at = NOW()`, `review_note`, `crm_contact_id`。
  - **`reject`**：更新 `status = 'rejected'`, `reviewed_by`, `reviewed_at = NOW()`, `review_note`，不发点数。
- `pages/admin/contacts/index.tsx`：新增顶部 Tab「全部联系人」与「待审核提交（带红点计数）」，支持管理员查看提交人、关联报告、企业邮箱、姓名、电话/WhatsApp/微信/LinkedIn、一键「验证邮箱 MX / 通过并奖励 10 Credits / 驳回（填原因）」。
- `pages/admin/users.tsx` & `pages/api/admin/users/*`：展示并支持管理员直接调整用户的 `Credits`（对应 `permanent_credits`，同时记 `admin_adjust` 流水）。

---

## 六、前端弹窗与报告详情页体验

- **报告详情页（`pages/reports/[id].tsx`）**：
  - 登录后直接全量展示报告正文；顶部工具栏保留：
    - 「下载离线 HTML」（首次显示 `消耗 10 Credits`，已下载过显示 `再次下载（免费）`）
    - 「采购联系人 [N 位]」（点击打开 `ReportContactsModal`；即便 `count === 0`，客户类报告也显示「补充联系人 +10 Credits」入口）
    - 「加入图谱（收藏）」（登录即用）
- **联系人弹窗（`components/ReportContactsModal.tsx`）**：
  - 支持两个视图/区域：
    1. **联系人查看区**：
       - 若未解锁且 `count > 0`：展示锁定态卡片（显示企业名、已收录人数、字段覆盖预览说明），点击「消耗 5 Credits 解锁全部联系人」（未登录时唤起登录弹窗）调用解锁 API 并实时更新 Navbar 余额。
       - 若已解锁：展示完整联系人列表（含邮箱、电话、WhatsApp、**微信**、LinkedIn、一键复制、邮箱活性核验）。
    2. **「+ 补充采购联系人（审核通过得 10 Credits）」抽屉/表单**：
       - 必填：姓名、企业邮箱（前端实时校验公共邮箱拦截）。
       - 选填：职位、部门、电话、WhatsApp、微信、LinkedIn、备注。
       - 提交成功后展示审核中反馈，可继续提交多条，通过一条奖励 10 Credits、持续累计。

---

## 七、验证与上线清单

1. 本地隔离测试库 `postgres_test` 运行新增 TDD 单元测试 + 全量回归测试（`npx vitest run`）全绿。
2. `npm run build` TypeScript 类型检查与生产构建零报错。
3. 更新 [docs/REQUIREMENTS.md](../../REQUIREMENTS.md) 同步最新业务规则与模块状态。
4. （部署阶段）将 `supabase/migrations/20261129000000_unified_credit_system.sql` 执行到生产 PostgreSQL（如需由用户确认后执行）。
