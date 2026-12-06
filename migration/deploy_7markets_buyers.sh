#!/bin/bash
set -euo pipefail

PROJECT_DIR="/home/ubuntu/Global-Trade-Buddy"
cd "$PROJECT_DIR"

echo "=== [1/3] 检查并解压七大市场迁移数据文件 ==="
if [ -f "migration/seven_markets_research_tasks.csv.gz" ]; then
    gunzip -kf migration/seven_markets_research_tasks.csv.gz
fi
if [ -f "migration/seven_markets_crm_contacts.csv.gz" ]; then
    gunzip -kf migration/seven_markets_crm_contacts.csv.gz
fi

if [ ! -f "migration/seven_markets_research_tasks.csv" ] || [ ! -f "migration/seven_markets_crm_contacts.csv" ]; then
    echo "❌ 找不到 CSV 数据文件！请先将 seven_markets_research_tasks.csv.gz 和 seven_markets_crm_contacts.csv.gz 上传至 $PROJECT_DIR/migration/"
    exit 1
fi

echo "=== [2/3] 导入全球七大市场高频采购商至 research_tasks (Priority 100, Tag antigravity) ==="
sudo -u postgres psql -d postgres -v ON_ERROR_STOP=1 -f migration/import_7markets_tasks.sql

echo "=== [3/3] 导入全球七大市场联系人至 crm_contacts (valid / risky / unverified) ==="
sudo -u postgres psql -d postgres -v ON_ERROR_STOP=1 -f migration/import_7markets_contacts.sql

echo "=== ✅ 七大市场数据部署完成！ ==="
