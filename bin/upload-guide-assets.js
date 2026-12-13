#!/usr/bin/env node
/**
 * 将「使用指南」教程视频（横版 16:9 + 竖版 9:16）、封面图及手册配图批量上传至腾讯云 COS（guide-assets/）
 *
 * 用法：
 *   node bin/upload-guide-assets.js          # 增量上传（已存在且大小一致则跳过）
 *   node bin/upload-guide-assets.js --force  # 强制全量覆盖上传
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const COS = require('cos-nodejs-sdk-v5');

require('dotenv').config({ path: '.env.production' });
require('dotenv').config({ path: '.env.local' });
require('dotenv').config();

const ROOT = path.resolve(__dirname, '..');
const VIDEO_OUT = path.join(ROOT, 'marketing-pipeline', 'user-guide-video', 'out');
const MANUAL_IMAGES = path.join(ROOT, 'docs', 'user-manual', 'images');
const POSTER_TMP = path.join(VIDEO_OUT, 'posters');
const FORCE = process.argv.includes('--force');

const Bucket = process.env.COS_BUCKET;
const Region = process.env.COS_REGION;
const SecretId = process.env.COS_SECRET_ID;
const SecretKey = process.env.COS_SECRET_KEY;

if (!Bucket || !Region || !SecretId || !SecretKey) {
  console.error('❌ 缺少 COS 环境变量（COS_BUCKET / COS_REGION / COS_SECRET_ID / COS_SECRET_KEY）');
  process.exit(1);
}

const cos = new COS({ SecretId, SecretKey });
const DOMAIN = process.env.COS_DOMAIN
  ? process.env.COS_DOMAIN.replace(/\/$/, '')
  : `https://${Bucket}.cos.${Region}.myqcloud.com`;

function headObjectSize(Key) {
  return new Promise((resolve) => {
    cos.headObject({ Bucket, Region, Key }, (err, data) => {
      if (err) return resolve(null);
      const len = Number(data?.headers?.['content-length']);
      resolve(Number.isFinite(len) ? len : null);
    });
  });
}

function uploadFile(localPath, Key, ContentType) {
  return new Promise((resolve, reject) => {
    cos.sliceUploadFile(
      {
        Bucket,
        Region,
        Key,
        FilePath: localPath,
        ContentType,
        Headers: {
          'Cache-Control': 'public, max-age=31536000, immutable',
        },
      },
      (err) => {
        if (err) return reject(err);
        resolve(`${DOMAIN}/${Key}`);
      }
    );
  });
}

function ensurePosters() {
  for (const orient of ['h', 'v']) {
    const srcDir = path.join(VIDEO_OUT, orient);
    const dstDir = path.join(POSTER_TMP, orient);
    fs.mkdirSync(dstDir, { recursive: true });
    for (const file of fs.readdirSync(srcDir).filter((f) => f.endsWith('.mp4'))) {
      const id = file.replace(/\.mp4$/, '');
      const mp4 = path.join(srcDir, file);
      const jpg = path.join(dstDir, `${id}.jpg`);
      // 取片头标题卡完整呈现的第 1.6 秒作为封面
      execFileSync(
        'ffmpeg',
        ['-y', '-loglevel', 'error', '-ss', '1.6', '-i', mp4, '-frames:v', '1', '-q:v', '3', jpg],
        { stdio: 'inherit' }
      );
    }
  }
}

async function main() {
  console.log('🎬 正在提取视频封面图（posters）...');
  ensurePosters();

  const tasks = [];
  for (const orient of ['h', 'v']) {
    const vDir = path.join(VIDEO_OUT, orient);
    for (const file of fs.readdirSync(vDir).filter((f) => f.endsWith('.mp4')).sort()) {
      tasks.push({
        local: path.join(vDir, file),
        key: `guide-assets/videos/${orient}/${file}`,
        mime: 'video/mp4',
      });
    }
    const pDir = path.join(POSTER_TMP, orient);
    for (const file of fs.readdirSync(pDir).filter((f) => f.endsWith('.jpg')).sort()) {
      tasks.push({
        local: path.join(pDir, file),
        key: `guide-assets/posters/${orient}/${file}`,
        mime: 'image/jpeg',
      });
    }
  }

  for (const file of fs.readdirSync(MANUAL_IMAGES).filter((f) => f.endsWith('.jpg')).sort()) {
    tasks.push({
      local: path.join(MANUAL_IMAGES, file),
      key: `guide-assets/images/${file}`,
      mime: 'image/jpeg',
    });
  }

  console.log(`☁️  准备上传 ${tasks.length} 个资源至 ${DOMAIN}/guide-assets/ ...`);
  let uploaded = 0;
  let skipped = 0;
  const manifest = { baseUrl: `${DOMAIN}/guide-assets`, updatedAt: new Date().toISOString(), files: [] };

  for (const item of tasks) {
    const size = fs.statSync(item.local).size;
    if (!FORCE) {
      const remoteSize = await headObjectSize(item.key);
      if (remoteSize === size) {
        skipped++;
        manifest.files.push(item.key);
        continue;
      }
    }
    const url = await uploadFile(item.local, item.key, item.mime);
    uploaded++;
    manifest.files.push(item.key);
    console.log(`  ✓ [${uploaded + skipped}/${tasks.length}] ${item.key} (${(size / 1048576).toFixed(2)} MB)`);
  }

  // 清理本地临时封面目录
  fs.rmSync(POSTER_TMP, { recursive: true, force: true });
  console.log(`\n✅ 完成！新上传 ${uploaded} 个，跳过未变更 ${skipped} 个。基准地址：${manifest.baseUrl}`);
}

main().catch((err) => {
  console.error('❌ 上传失败:', err);
  process.exit(1);
});
