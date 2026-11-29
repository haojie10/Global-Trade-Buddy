# GlobalTradeBuddy 产品需求与决策沉淀文档 (REQUIREMENTS.md)

> **文档定位**：本项目所有产品功能迭代、业务规则共识、跨会话讨论沉淀以及技术选型决策记录（ADR）。  
> **使用原则**：任何新会话/Agent 在接手新需求开发或讨论前，必须先查阅本文档，并在达成新共识后及时在此追加/更新。

---

## 一、 🚀 功能模块看板与迭代进度 (Roadmap & Status)

| 模块 | 核心功能点 | 当前状态 | 关联文件 / 说明 |
| :--- | :--- | :---: | :--- |
| **会员与权益** | 统一 Credit 代币引擎 (双池点数 + 流水审计 + 注册 500 点) | `[已上线]` | `lib/credit-service.ts`, `supabase/migrations/20261129000000_unified_credit_system.sql` |
| **会员与权益** | 登录免费在线阅读全站报告 + 离线 HTML 下载扣 10 点 (复下免费) | `[已上线]` | `pages/reports/[id].tsx`, `pages/api/user/report-download.ts` |
| **会员与权益** | 客户联系人打包解锁扣 5 点 (复看免费，未解锁严格脱敏) | `[已上线]` | `pages/api/reports/[id]/contacts.ts`, `pages/api/reports/[id]/unlock-contacts.ts` |
| **会员与权益** | 邀请好友双方各获赠 +100 Credits | `[已上线]` | `pages/api/user/invite.ts`, `components/MembershipTiersSection.tsx` |
| **会员与权益** | 采购联系人 UGC 众包共享 + 后台管理员审核奖励 +10 Credits (无限累计) | `[已上线]` | `pages/api/contacts/contribute.ts`, `pages/api/admin/contacts/review.ts`, `pages/admin/contacts/index.tsx` |
| **会员与权益** | 会员方案分层展示与商业化收费入口 (暂隐藏前端卡片，保留扩展开关) | `[待开启]` | `Navbar.tsx` (`hidePromotionalBanner`), `MembershipTiersSection.tsx` (`showTierCards`) |
| **商业化支付** | 支付渠道选型 (蓝兔支付 ltzf.cn / 聚合易支付) | `[已确认]` | 详见 ADR-001，支持个人微信/支付宝扫码 |
| **商业化支付** | 数据库订单表 (`orders`) & 回调日志表 (`payment_webhooks_log`) | `[待开发]` | 准备编写 SQL Migration |
| **商业化支付** | 统一下单 API (`/api/payment/create-order`) | `[待开发]` | 支持按需点数包、月付、年付下单 |
| **商业化支付** | 异步回调 Webhook (`/api/payment/webhook`) | `[待开发]` | 验签、幂等性发放点数与升级会员 |
| **商业化支付** | 前端收银台 (Modal / 扫码支付弹窗) | `[待开发]` | 轮询订单支付状态 |
| **行业百科 (Wiki)** | 公开 SSR 行业百科大厅、流通图谱、价格瀑布与 GEO (`/llms.txt`, `.md`) | `[已上线]` | `pages/wiki/`, `pages/api/llms.ts`, `pages/admin/wiki.tsx` |
| **拓扑图谱** | 3 级企业/行业关系图谱自由穿透 | `[已上线]` | 研报详情与关系图谱组件 |

---

## 二、 💡 核心业务规则共识 (Business Rules Consensus)

### 1. 统一 Credit 收支定价标准 (2026-11-29 最新共识，已上线)

| 行为类型 | Credits 变动 | 规则与前置条件 |
| :--- | :---: | :--- |
| **新用户注册** | **+500** | 自动入账 `permanent_credits`（存量老用户按 `MAX(500, download_quota×10 + free_quota×5)` 兜底迁移） |
| **邀请好友注册成功** | **双方各 +100** | 通过专属邀请链接注册绑定后，邀请人与被邀请人各获赠 +100 Credits |
| **在线阅读深度研报 / 企业洞察** | **0 (免费)** | 登录账号即可免费在线阅读全站所有报告、收藏入图谱及保存笔记；未登录仅看摘要并引导登录 |
| **导出 HTML 离线完整独立研报** | **-10** | 按 `(user_id, report_id)` 首次下载扣 10 Credits，同账号后续重复下载同一报告免费 |
| **解锁单个客户采购决策人联系方式** | **-5** | 按 `(user_id, report_id)` 首次打包解锁该客户名下全部联系人扣 5 Credits，之后永久免费复看；未解锁前接口严格不返回邮箱/电话明文 |
| **UGC 补充客户采购联系人** | **+10 / 条** | 姓名与企业官方邮箱必填（强拦截公共免费邮箱），电话/WhatsApp/微信/LinkedIn 选填；待管理员后台审核通过后自动写入 `crm_contacts` 并发放 +10 Credits，**可不断累计** |
| **AI 研报智能总结 / 跨行业问答 (未来规划)** | **-2** | 每次调用大模型针对研报进行深度 Q&A |

---

### 2. 五档会员与点数定价矩阵 (Membership & Credit Matrix)

| 档位名称 | 价格设定 | 获得 Credits 额度 | 点数单价对比 | 点数有效期 | 核心特权与业务说明 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. 免费版 (Free)** | **¥0** / 永久 | **100 Credits** (注册即领) | - | 永久有效 | • 初始体验 10 篇研报<br>• 邀请好友双方各得 **+30 Credits**<br>• 共享买手联系人：**+10 Credits/个** |
| **2. 按需充值包 (Pay-as-you-go)** | **¥29** (300点)<br>**¥59** (700点)<br>**¥99** (1,300点)<br>**¥199** (3,000点) | 自选点数包<br>*(300~3,000点)* | 约 ¥0.066 ~ ¥0.096 / 点 | **永久有效**<br>(永不清零) | • **无需订阅**，适合临时或低频查阅报告的外贸人<br>• 随买随用，永久不过期<br>• 享有与单篇研报解锁完全相同的权益 |
| **3. Pro 月度订阅 (Monthly)** | **¥29** / 月 | **600 Credits** / 月<br>*(可看 60 篇报告)* | 约 ¥0.048 / 点 | 30 天周期<br>(到期重置刷新) | • 适合展会期、单月高频开拓客户的业务员<br>• 3 级企业关系图谱自由穿透<br>• 共享买手联系人享 1.5 倍加成 (**+15 Credits/个**) |
| **4. Pro 年度订阅 (Annual - 主推 ⭐)** | **¥199** / 年<br>*(低至 ¥16.5/月，省 43%)* | **600 Credits** / 月<br>*(全年累计 7,200点)* | **约 ¥0.027 / 点**<br>*(性价比之王)* | 每月按账单日<br>自动充能 600 点 | • **全站核心爆款转化点**<br>• 全年行业拓扑图谱自由穿透<br>• 专属客服、优先获取最新大客户情报<br>• 邀请好友奖励升级 (**+100 Credits/位**) |
| **5. 企业定制版 (Enterprise)** | **¥1,999+** / 年 (商务洽谈) | **3,000+ Credits** / 月<br>*(团队共享池)* | 商务定制 | 订阅期内按月重置 | • 支持 5~20 个子账号统一管理与点数池共享<br>• 批量导出离线研报与数据 API 对接<br>• 1v1 定制企业情报图谱与供应链穿透 |

---

### 3. 数据众包机制：共享采购联系人赚取 Credit (UGC Data Flywheel)

为鼓励外贸销售人员盘活存量客户资源并丰富平台底层 CRM 库，建立“数据互换”机制：
* **基础兑换率**：用户提交 1 位真实有效的海外企业采购决策人邮箱并通过系统校验 ➡️ **奖励 +10 Credits**（直接等价于免费兑换 1 篇深度研报阅读，或换取 2 位其他买手联系方式）。
* **防作弊与风控规则**：
  1. **企业域名限制**：仅限企业企业域名邮箱（自动拦截 `@gmail.com`, `@qq.com`, `@163.com`, `@foxmail.com` 等公共免费邮箱）。
  2. **SMTP 自动化握手核验**：调用项目已有的 `/api/contacts/verify-single` 服务进行在线可达性探测，验证真实有效后即时发放奖励。
  3. **唯一性去重**：库内已收录的相同邮箱不重复发放奖励。
  4. **月度上限保护**：Free 用户每月通过众包最多获取 500 Credits，防止脚本批量刷取。

---

### 4. 点数余额与扣减优先级逻辑 (Credit Engine)

* **数据库字段设计**：
  * `subscription_credits` INT DEFAULT 0：订阅周期点数（月付/年付每月自动充能，当月周期结束时重置刷新）。
  * `permanent_credits` INT DEFAULT 100：永久点数（注册赠送、按需点数包购买、UGC 联系人众包奖励、邀请好友奖励，永不过期）。
  * `member_tier` VARCHAR DEFAULT 'free'：`'free'` | `'pro_monthly'` | `'pro_annual'` | `'enterprise'`。
  * `pro_subscribed_at` TIMESTAMP WITH TIME ZONE：订阅起始时间。
  * `pro_cycle_expires_at` TIMESTAMP WITH TIME ZONE：当前 30 天月度周期的截止时间。
* **消费扣减顺序**：
  $$\text{先扣除即将过期的 } subscription\_credits \longrightarrow \text{不足时扣除永久点数 } permanent\_credits$$

---

## 三、 ⚖️ 架构与技术决策记录 (ADR)

### ADR-001: 个人免执照微信/支付宝收款方案选型
* **背景**：项目需为 Pro 会员（月付/年付）与按需点数包开通微信和支付宝扫码收款能力，但目前无企业/个体工商户对公资质。
* **备选方案调研**：
  1. *方案 A（普通易支付平台，如 fqzf.cc）*：开户费低（¥5），但资金沉淀在第三方平台资金池，需手动提现，存在平台跑路或查封风险。
  2. *方案 B（正规小微直连，如 蓝兔支付 ltzf.cn / 虎皮椒 xunhupay）*：开户费约 ¥50~100，个人身份证即可签约微信/支付宝小微商户，**资金直接由微信/支付宝官方清算到个人银行卡/微信零钱，零资金滞留风险**，综合费率约 1.3%。
* **最终决策**：
  * **首选推荐**：蓝兔支付（`ltzf.cn`）或 虎皮椒（直连结算、安全合规）。
  * **架构兼容性设计**：后端编写标准的统一支付驱动适配层（`PaymentDriver`），后续切换支付通道或升级为企业微信支付仅需变更 `.env` 配置，订单处理与会员升级业务逻辑零修改。

---

## 四、 📝 后续落地待办清单 (Roadmap Backlog)

- [ ] **1. 数据库升级 Migration**：
  - 更新 `users` 表结构：添加 `subscription_credits`, `permanent_credits`, `member_tier` 等字段，将老旧的 `free_quota` / `download_quota` 数据平滑迁移。
  - 创建 `orders` 表：记录 `order_no`, `user_id`, `tier`, `amount_cents`, `credits_to_add`, `status ('pending'|'paid'|'cancelled'|'refunded')`, `paid_at`。
  - 创建 `payment_webhooks_log` 表：记录支付回调原始 Payload，确保幂等性。
  - 创建 `crm_contact_contributions` 表：记录用户贡献的联系人、核验状态、发放奖励记录。
- [ ] **2. 后端核心 API 开发**：
  - `lib/credit-service.ts`：统一的 Credit 查询、优先扣除、充值与消费日志模块。
  - `POST /api/payment/create-order`：支持按需点数包、月付、年付统一预下单。
  - `POST/GET /api/payment/webhook`：接收支付回调，验签成功后加点或升级 Pro。
  - `POST /api/contacts/contribute`：接收用户提交联系人、异步/同步 SMTP 探测并奖励 10 点。
  - `POST /api/user/report-download`：改造为扣除 5 点（前置校验报告已解锁）。
- [ ] **3. 前端界面改造**：
  - 导航栏与用户中心：统一展示 `⚡ 剩余算力 (Credits)`（悬浮显示：周期点数 + 永久点数）。
  - 会员专区：更新为全新的五档卡片与按需购买收银台。
  - 研报详情页联系人弹窗：增加「共享采购联系人赚 10 Credits」入口。
