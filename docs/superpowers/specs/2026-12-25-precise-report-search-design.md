# 报告大厅精准搜索与意图隔离设计规格

- 日期：2026-12-25
- 范围：`/reports` 报告大厅服务端检索（[lib/reports-query.ts](../../../lib/reports-query.ts)）、意图解析模块（`lib/report-search-intent.ts`）、列表组件（[components/ReportList.tsx](../../../components/ReportList.tsx)）及报告大厅页（[pages/reports/index.tsx](../../../pages/reports/index.tsx)）
- 依赖前提：基于 `3ca2d78` 的服务端分页架构，**不改动首屏分页策略与缓存结构**。

## 1. 目标与核心原则

解决线上 18,620 篇报告（客户洞察 18,036 篇 / 品类分析 584 篇）检索时噪音率高达 70%~90%、核心报告被压到几十页之后、搜产品带出大量无关公司报告的问题：

1. **彻底移除 T4（摘要 `summary`）与非主体关系实体**（`channel` / `competitor` / `supplier`）检索，宁缺毋滥。
2. **产品意图自动隔离**：用户搜具体产品词或行业大类词（且未手动切到「客户洞察」）时，自动限定 `category = 'product'`，不带出客户洞察。
3. **公司检索主体优先 + 渠道品类随行**：搜公司名（如 `walmart` / `沃尔玛`）时，主实体精确匹配排最前，其次子公司/区域公司，最后标题含该公司的渠道品类报告排在后面一起显示。
4. **防误伤与多词组合**：英文词 ASCII 独立词边界防 `Targetti`/`Targets` 误伤；中文排除高频粘连误匹配（如 `舞台灯光` 不匹配 `台灯`）；多词空格按 `AND` 组合跨字段匹配；支持中英零售商/高频品类互通与去空格/连字符归一。
5. **精准空态引导定制**：搜未收录品类（如 `吊灯`、`花盆`）返回 0 条时，提供直达「申请定制报告」弹窗的入口（按需懒加载，不增加首屏体积）。

## 2. 模块设计

### 2.1 `lib/report-search-intent.ts`（纯函数模块，供服务端 SQL 与前端本地模式共享）

- `decodeHtmlEntities(text: string): string`：解码 `&amp;`、`&#x27;`、`&#39;`、`&quot;`、`&lt;`、`&gt;`、`&apos;`。
- `escapeRegex(text: string): string`：安全转义正则元字符。
- `normalizeCompact(text: string): string`：小写并去除空白、连字符、下划线、点号与撇号（`Home Depot` / `homedepot`、`Wal-Mart` / `walmart`、`Sainsbury's` 归一）。
- `parseSearchIntent(rawQuery: string, selectedCategory?: string): ParsedSearchIntent`
  - 清洗并截断输入（上限 100 字符），按空白切分最多 5 个 token；同时保留完整归一化查询串 `normalizedFullQuery` 用于主实体精确/前缀匹配（如 `home depot` 整体作为一个公司名优先匹配）。
  - 对每个 token 进行类型识别：
    - `region`：命中 `ADMIN_STANDARD_COUNTRIES`、大区及常用别名（北美/北美洲/欧洲/欧盟/澳洲/澳大利亚/英美德法等），展开对应的 `regionTokens`。
    - `industry`：命中 `STANDARD_CATEGORIES` 或核心大类简称（`照明`→`照明产品`、`家电`→`家用电器`、`宠物`→`宠物用品`、`卫浴`→`卫浴设备`、`餐厨`/`厨具`→`餐厨器皿`、`汽配`→`汽车配件`、`文具`→`办公文具`、`家纺`→`家用纺织品`、`个护`→`个人护理用具`、`母婴`/`孕婴童`→`孕婴童用品`、`建材`→`建筑及装饰材料`、`家装`/`装饰品`→`家居装饰品` 等），记录 `matchedIndustries`。
    - `product`：命中 `CATEGORY_KEYWORDS_MAP` 细分关键词、常见产品中英同义词或中文常见品类词根（且排除含公司后缀词如 `公司/集团/超市/零售/控股/科技/有限/商店`）。
    - `general`：公司名、品牌名及其他未知词。
  - 同义词与格式扩展：
    - 高频零售商中英双向映射（`walmart`↔`沃尔玛`、`costco`↔`开市客`、`ikea`↔`宜家`、`carrefour`↔`家乐福`、`home depot`↔`家得宝`、`target`↔`塔吉特`、`aldi`↔`奥乐齐`、`lidl`↔`利多`、`tesco`↔`乐购`、`amazon`↔`亚马逊`、`lowe`↔`劳氏`）。
    - 高频品类词中英双向映射（`table lamp`/`desk lamp`↔`台灯`、`floor lamp`↔`落地灯`、`ceiling light`/`ceiling lamp`↔`吸顶灯`、`wall lamp`/`wall light`↔`壁灯`、`floodlight`↔`投光灯`、`work light`↔`工作灯`、`strip light`↔`灯带`、`air fryer`↔`空气炸锅`、`coffee maker`/`coffee machine`↔`咖啡机`、`thermos`/`insulated bottle`↔`保温杯`）。
    - 合并多词英文短语：如用户输入 `home depot`、`table lamp`、`desk lamp`、`air fryer`、`best buy`、`dollar tree`、`dollar general` 时，先做短语识别为一个完整 token，避免拆散后误匹配。
  - 英文词边界正则生成：纯 ASCII 字母/数字 token（如 `target`、`walmart`、`led`）使用 `(^|[^a-z0-9])<escaped>([^a-z0-9]|$)`。
  - 中文反误伤排除词：如 `台灯` 排除 `舞台灯光|舞台灯|控制台灯`；`壁灯` 排除 `隔壁灯`。
  - **产品意图自动隔离**：`autoCategoryLock = 'product'` 当且仅当 `(selectedCategory === 'All' || !selectedCategory)` 且存在至少一个 `product` 或 `industry` token 且**不存在** `general` token。

### 2.2 服务端检索与打分（[lib/reports-query.ts](../../../lib/reports-query.ts)）

- **无 `q` 时**：SQL 结构保持极简（不 JOIN `entities`，直接 `ORDER BY r.created_at DESC`），确保首屏分页零性能回归。
- **有 `q` 时**：
  - `LEFT JOIN entities pe ON r.primary_entity_id = pe.id`
  - 若 `intent.autoCategoryLock === 'product'`，自动附加 `r.category = 'product'`。
  - **每个 token 按类型生成独立 `AND` 过滤子句**：
    - `region` token：匹配 `r.market_region` 分段等于 `regionTokens` 或 `r.title` 命中该词。
    - `industry` token：
      - 若 `r.category = 'product'`：匹配 `r.title` 命中该词 OR `EXISTS (report_industries + industries 匹配 matchedIndustries)`。
      - 若 `r.category = 'customer'`（仅用户显式选了客户洞察或与公司词组合时才可达）：仅匹配 `r.title` 命中该词，绝不把数千篇行业客户拉出来。
    - `product` token：匹配 `r.title`（带反误伤清理 + 词边界 + 中英同义词）。
    - `general` token（公司/品牌名）：匹配 `r.title`（带词边界 + 零售商中英别名 + HTML 实体兼容） OR `pe.canonical_name`（含去空格/连字符归一） OR `EXISTS (SELECT 1 FROM entity_aliases ea WHERE ea.entity_id = r.primary_entity_id AND ...)`。
  - **分层相关性打分 `relevance_score`**（降序，同分按 `r.created_at DESC`）：
    - `100`：`customer` 且 `pe.canonical_name` 或其 `entity_aliases` 精确等于查询词（或其去空格归一/中英别称）
    - `85`：`customer` 且 `pe.canonical_name` 或 `r.title` 公司名前缀匹配查询词
    - `75`：`product` 且 `r.title` 直接命中所有非地区主题词
    - `65`：`customer` 且 `r.title` 命中查询词（如子公司/括号标注 `Hayneedle (Walmart Home Division)`）
    - `60`：`product` 且 `r.title` 命中公司/渠道查询词（如《美国 Walmart 空气炸锅渠道调研报告》，确保排在公司报告后面一起显示）
    - `30`：`product` 通过 `industries` 行业大类命中
  - **清理下拉筛选摘要噪音**：
    - `industry` 下拉筛选移除 `OR r.summary ILIKE`，仅保留 `report_industries` + `r.title`。
    - `region` 下拉筛选移除 `OR r.summary ILIKE ANY(...)`，仅保留 `r.market_region` + `r.title`。
  - **标题解码**：返回 `PlatformReport.title` 时执行 `decodeHtmlEntities`。

### 2.3 前端配合（[components/ReportList.tsx](../../../components/ReportList.tsx) & [pages/reports/index.tsx](../../../pages/reports/index.tsx)）

- 更新搜索框 `placeholder`：`搜索公司名、产品品类（如 Walmart、台灯、美国 台灯）...`。
- 新增可选回调 `onRequestCustomReport?: (keyword: string) => void`：当存在搜索词且返回 0 条结果时，展示精准空态与「申请定制报告」按钮。
- [pages/reports/index.tsx](../../../pages/reports/index.tsx) 使用 `dynamic(() => import('../../components/FeedbackModal'), { ssr: false })` 按需挂载定制弹窗。
- `filterReports()` 本地模式同步复用 `parseSearchIntent` + 分层打分排序 + `decodeHtmlEntities`，保持 `/my-graph` 与 `/reports` 体验一致。

## 3. 安全与性能验证点

- 全部 SQL 参数走 `$1..$n` 占位符绑定，正则输入经 `escapeRegex` 转义并限制 token 数量（≤5）和长度（≤100）。
- 单元测试覆盖：意图识别、词边界、中文反误伤、产品意图隔离、多词组合、分层打分、SQL 防注入、空态定制入口。
- 真实线上 18,620 篇数据回归验证：确保 `walmart`/`沃尔玛`/`target`/`台灯`/`照明`/`美国 台灯`/`吊灯` 等全部达到预期准确度与排序。
