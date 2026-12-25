#!/usr/bin/env node
/**
 * dedupe-cos-images.js — 存量 COS 重复图片合并去重脚本（安全幂等版）
 *
 * 用法：
 *   node bin/dedupe-cos-images.js --dry-run            # 仅预览可合并的重复图片与预计影响的 DB 行数，不做任何写入
 *   node bin/dedupe-cos-images.js                      # 合并所有重复次数 >= 2 的图片到 img_sha256_ 标准文件名并重写 DB 引用
 *   node bin/dedupe-cos-images.js --min-count=10       # 仅合并高频重复图片（如模板 Logo）
 *
 * 设计与安全保障：
 *   1. 先为每组重复内容生成标准内容寻址对象 report-images/img_sha256_<32hex>.<ext>（与 lib/storage.ts 完全一致）并确认已在 COS 落地。
 *   2. 数据库侧仅用 regexp_matches 提取 (id, files[])，绝不拉取全量 HTML 进 Node.js 内存。
 *   3. 按主键 id 执行 REPLACE(col, 'report-images/old', 'report-images/canonical')，无全表锁、可断点重跑、完全幂等。
 *   4. 本脚本默认不直接删除旧 COS 文件；执行完毕后在管理后台点击「一键物理清理孤儿图片」即可核对数量并统一清理。
 */

const crypto = require('crypto');
const { Pool } = require('pg');
const COS = require('cos-nodejs-sdk-v5');
require('dotenv').config();

const PREFIX = 'report-images/';
const isDryRun = process.argv.includes('--dry-run');
const minCountArg = process.argv.find((a) => a.startsWith('--min-count='));
const MIN_DUPLICATE_COUNT = Math.max(2, parseInt(minCountArg ? minCountArg.split('=')[1] : '2', 10) || 2);

const SCAN_TABLES = [
  { table: 'reports', column: 'content_html', optional: false },
  { table: 'news', column: 'content', optional: true },
  { table: 'articles', column: 'content_html', optional: true },
  { table: 'report_submissions', column: 'content_html', optional: true },
];

function guessContentType(ext) {
  const map = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    svg: 'image/svg+xml',
  };
  return map[ext] || 'application/octet-stream';
}

function buildCanonicalName(buffer, ext) {
  const cleanExt = (ext || 'png').toLowerCase().replace(/[^a-z0-9]/g, '') || 'png';
  const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 32);
  return `img_sha256_${hash}.${cleanExt}`;
}

async function listAllCosObjects(cos, Bucket, Region) {
  const items = [];
  let marker = undefined;
  do {
    const res = await new Promise((resolve, reject) => {
      cos.getBucket(
        { Bucket, Region, Prefix: PREFIX, Marker: marker, MaxKeys: 1000 },
        (err, data) => (err ? reject(err) : resolve(data))
      );
    });
    for (const item of res.Contents || []) {
      if (!item.Key || !item.Key.startsWith(PREFIX) || item.Key === PREFIX) continue;
      const fileName = item.Key.slice(PREFIX.length);
      if (!fileName) continue;
      items.push({
        key: item.Key,
        fileName,
        etag: (item.ETag || '').replace(/"/g, ''),
        size: Number(item.Size || 0),
      });
    }
    const isTruncated = res.IsTruncated === 'true' || res.IsTruncated === true;
    marker = isTruncated ? res.NextMarker : undefined;
  } while (marker);
  return items;
}

async function runWithConcurrency(list, limit, worker) {
  let idx = 0;
  const runners = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (idx < list.length) {
      const current = idx++;
      await worker(list[current], current);
    }
  });
  await Promise.all(runners);
}

async function main() {
  const Bucket = process.env.COS_BUCKET;
  const Region = process.env.COS_REGION;
  const SecretId = process.env.COS_SECRET_ID;
  const SecretKey = process.env.COS_SECRET_KEY;
  const dbUrl = process.env.DATABASE_URL;

  if (!Bucket || !Region || !SecretId || !SecretKey) {
    console.error('❌ 缺少 COS 环境变量 (COS_BUCKET / COS_REGION / COS_SECRET_ID / COS_SECRET_KEY)');
    process.exit(1);
  }
  if (!dbUrl) {
    console.error('❌ 缺少 DATABASE_URL 环境变量');
    process.exit(1);
  }

  console.log('');
  console.log('==============================================================');
  console.log(`  COS 存量重复图片安全合并脚本 (${isDryRun ? 'DRY-RUN 预览' : 'LIVE 执行'})`);
  console.log(`  合并阈值: 重复次数 >= ${MIN_DUPLICATE_COUNT}`);
  console.log('==============================================================');

  const cos = new COS({ SecretId, SecretKey, Timeout: 30000 });

  // 1. 枚举 COS 全量对象并按 ETag + Size 分组
  console.log('\n📦 Step 1/4: 枚举 COS report-images/ 全部对象...');
  const allObjects = await listAllCosObjects(cos, Bucket, Region);
  console.log(`   共发现 ${allObjects.length.toLocaleString()} 个对象`);

  const groups = new Map();
  for (const obj of allObjects) {
    // 跳过分片上传 ETag（含 '-'）或空 ETag
    if (!obj.etag || obj.etag.includes('-')) continue;
    const groupKey = `${obj.etag}:${obj.size}`;
    if (!groups.has(groupKey)) groups.set(groupKey, []);
    groups.get(groupKey).push(obj);
  }

  const dupGroups = Array.from(groups.values())
    .filter((g) => g.length >= MIN_DUPLICATE_COUNT)
    .sort((a, b) => b.length - a.length);

  const totalDupObjects = dupGroups.reduce((sum, g) => sum + g.length, 0);
  const reclaimableObjects = dupGroups.reduce((sum, g) => sum + (g.length - 1), 0);
  const reclaimableBytes = dupGroups.reduce((sum, g) => sum + (g.length - 1) * g[0].size, 0);

  console.log(`   重复内容组数: ${dupGroups.length}`);
  console.log(`   涉及对象总数: ${totalDupObjects.toLocaleString()} 个`);
  console.log(`   可回收冗余对象: ${reclaimableObjects.toLocaleString()} 个 (约 ${(reclaimableBytes / 1024 / 1024).toFixed(2)} MB)`);

  if (dupGroups.length === 0) {
    console.log('\n🎉 没有满足阈值的重复图片，无需合并。');
    return;
  }

  console.log('\n   重复次数 Top 5:');
  dupGroups.slice(0, 5).forEach((g, i) => {
    console.log(`     [${i + 1}] ${g.length.toLocaleString()} 份 × ${(g[0].size / 1024).toFixed(1)} KB (例: ${g[0].fileName})`);
  });

  // 2. 为每组重复文件准备标准 img_sha256_ 目标文件（先落地 COS，再改 DB）
  console.log(`\n🔑 Step 2/4: ${isDryRun ? '模拟映射' : '计算 SHA-256 并在 COS 落地'} ${dupGroups.length} 个标准文件...`);
  const oldToCanonical = new Map();
  let createdCanonical = 0;
  let reusedCanonical = 0;

  if (isDryRun) {
    for (const g of dupGroups) {
      const existingCanonical = g.find((x) => x.fileName.startsWith('img_sha256_'));
      const ext = (g[0].fileName.split('.').pop() || 'png').toLowerCase();
      const targetName = existingCanonical ? existingCanonical.fileName : `img_sha256_preview_${g[0].etag.slice(0, 16)}.${ext}`;
      for (const obj of g) {
        if (obj.fileName !== targetName) {
          oldToCanonical.set(obj.fileName, targetName);
        }
      }
    }
  } else {
    let processedGroups = 0;
    await runWithConcurrency(dupGroups, 8, async (g) => {
      const existingCanonical = g.find((x) => x.fileName.startsWith('img_sha256_'));
      let canonicalName;

      if (existingCanonical) {
        canonicalName = existingCanonical.fileName;
        reusedCanonical++;
      } else {
        // 下载 1 份样本计算真实 SHA-256，确保与 lib/storage.ts 未来上传路径完全一致
        const sample = g[0];
        const sampleData = await new Promise((resolve, reject) => {
          cos.getObject({ Bucket, Region, Key: sample.key }, (err, data) => (err ? reject(err) : resolve(data)));
        });
        const body = sampleData.Body;
        const ext = (sample.fileName.split('.').pop() || 'png').toLowerCase();
        canonicalName = buildCanonicalName(body, ext);
        const canonicalKey = `${PREFIX}${canonicalName}`;

        const exists = await new Promise((resolve) => {
          cos.headObject({ Bucket, Region, Key: canonicalKey }, (err) => resolve(!err));
        });

        if (exists) {
          reusedCanonical++;
        } else {
          await new Promise((resolve, reject) => {
            cos.putObject(
              {
                Bucket,
                Region,
                Key: canonicalKey,
                Body: body,
                ContentType: sampleData.headers?.['content-type'] || guessContentType(ext),
              },
              (err) => (err ? reject(err) : resolve())
            );
          });
          createdCanonical++;
        }
      }

      for (const obj of g) {
        if (obj.fileName !== canonicalName) {
          oldToCanonical.set(obj.fileName, canonicalName);
        }
      }

      processedGroups++;
      if (processedGroups % 50 === 0 || processedGroups === dupGroups.length) {
        console.log(`   标准文件进度: ${processedGroups} / ${dupGroups.length} (新建 ${createdCanonical}, 复用 ${reusedCanonical})`);
      }
    });
  }

  console.log(`   映射表构建完成: 共 ${oldToCanonical.size.toLocaleString()} 个旧文件名 -> 标准文件名`);

  // 3. 扫描并按主键安全替换数据库中的引用 URL
  console.log(`\n🗄️  Step 3/4: ${isDryRun ? '扫描统计' : '安全替换'} 数据库引用...`);
  const pool = new Pool({ connectionString: dbUrl, ssl: undefined, max: 4 });

  try {
    let totalRowsMatched = 0;
    let totalRowsUpdated = 0;

    for (const target of SCAN_TABLES) {
      let rows;
      try {
        const res = await pool.query(`
          SELECT t.id, array_agg(DISTINCT m[1]) AS files
          FROM ${target.table} t,
               regexp_matches(t.${target.column}, 'report-images/([a-zA-Z0-9_.-]+)', 'g') AS m
          WHERE t.${target.column} LIKE '%report-images/%'
          GROUP BY t.id
        `);
        rows = res.rows;
      } catch (err) {
        if (target.optional && err.code === '42P01') {
          console.log(`   ⏭️  表 ${target.table} 不存在，跳过`);
          continue;
        }
        throw err;
      }

      // 筛出包含待合并文件名的记录
      const tasks = [];
      for (const row of rows) {
        const replacements = [];
        for (const f of row.files || []) {
          const canonical = oldToCanonical.get(f);
          if (canonical && canonical !== f) {
            replacements.push([`${PREFIX}${f}`, `${PREFIX}${canonical}`]);
          }
        }
        if (replacements.length > 0) {
          tasks.push({ id: row.id, replacements });
        }
      }

      totalRowsMatched += tasks.length;
      console.log(`   表 ${target.table}: 扫描 ${rows.length.toLocaleString()} 行含图记录，需合并 ${tasks.length.toLocaleString()} 行`);

      if (!isDryRun && tasks.length > 0) {
        let updatedInTable = 0;
        await runWithConcurrency(tasks, 4, async (task) => {
          for (const [oldRef, newRef] of task.replacements) {
            await pool.query(
              `UPDATE ${target.table} SET ${target.column} = REPLACE(${target.column}, $1, $2) WHERE id = $3`,
              [oldRef, newRef, task.id]
            );
          }
          updatedInTable++;
          if (updatedInTable % 1000 === 0 || updatedInTable === tasks.length) {
            console.log(`     ${target.table} 更新进度: ${updatedInTable.toLocaleString()} / ${tasks.length.toLocaleString()}`);
          }
        });
        totalRowsUpdated += updatedInTable;
      }
    }

    console.log('\n==============================================================');
    if (isDryRun) {
      console.log(`🔍 DRY-RUN 预览结束：`);
      console.log(`   预计更新数据库记录: ${totalRowsMatched.toLocaleString()} 行`);
      console.log(`   预计可回收冗余对象: ${reclaimableObjects.toLocaleString()} 个 (约 ${(reclaimableBytes / 1024 / 1024).toFixed(2)} MB)`);
      console.log('   确认无误后去掉 --dry-run 正式执行。');
    } else {
      console.log(`✅ Step 4/4: 存量引用合并完成！`);
      console.log(`   已更新数据库记录: ${totalRowsUpdated.toLocaleString()} 行`);
      console.log(`   新建标准文件: ${createdCanonical} 个 | 复用标准文件: ${reusedCanonical} 个`);
      console.log('   👉 下一步：打开管理后台「对象存储垃圾回收 (COS GC)」，先点击检测确认孤儿数量，再一键物理清理即可彻底回收冗余文件。');
    }
    console.log('==============================================================\n');
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('\n❌ 去重脚本执行失败:', err);
  process.exit(1);
});
