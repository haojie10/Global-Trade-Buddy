/**
 * 百度搜索资源平台 API 自动推送与智能轮询脚本
 * 
 * 使用方式:
 *   node bin/push-to-baidu.js              # 正常执行推送（默认根据当天剩余配额或设置上限）
 *   node bin/push-to-baidu.js --dry-run    # 仅预览待推送的 URL 列表，不发起真实请求
 *   node bin/push-to-baidu.js --limit=10   # 自定义单次推送条数
 */

const { Pool } = require('pg');
const https = require('https');
const http = require('http');
require('dotenv').config({ path: '.env.production' });
require('dotenv').config({ path: '.env.local' });
require('dotenv').config();

// 1. 基础配置
// 百度站长绑定的 site 标识（经实测百度验证格式为 www.marketgraphic.cn）
const SITE_PARAM = (process.env.BAIDU_PUSH_SITE || 'www.marketgraphic.cn').replace(/^https?:\/\//, '').replace(/\/+$/, '');
const BASE_URL = `https://${SITE_PARAM}`;
const TOKEN = process.env.BAIDU_PUSH_TOKEN || 'RHoP3e1b7xMRJAzs';

const args = process.argv.slice(2);
const isDryRun = args.includes('--dry-run');
const limitArg = args.find(arg => arg.startsWith('--limit='));
const customLimit = limitArg ? parseInt(limitArg.split('=')[1], 10) : (process.argv[2] && !isNaN(parseInt(process.argv[2])) ? parseInt(process.argv[2], 10) : null);
const PUSH_LIMIT = customLimit || parseInt(process.env.BAIDU_PUSH_LIMIT || '10', 10);

const connectionString = process.env.DATABASE_URL;

let pool = null;
if (connectionString) {
  pool = new Pool({
    connectionString,
    ssl: undefined,
    connectionTimeoutMillis: 3000
  });
}

// 2. HTTP POST 请求封装（向百度提交 URL 列表）
function postUrlsToBaidu(siteParam, token, urls) {
  return new Promise((resolve, reject) => {
    const postData = urls.join('\n');
    const endpoint = `http://data.zz.baidu.com/urls?site=${encodeURIComponent(siteParam)}&token=${token}`;
    const urlObj = new URL(endpoint);

    const options = {
      hostname: urlObj.hostname,
      port: urlObj.port || 80,
      path: `${urlObj.pathname}${urlObj.search}`,
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain',
        'Content-Length': Buffer.byteLength(postData)
      }
    };

    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          resolve({ statusCode: res.statusCode, data: parsed });
        } catch (e) {
          resolve({ statusCode: res.statusCode, raw: body });
        }
      });
    });

    req.on('error', (err) => reject(err));
    req.write(postData);
    req.end();
  });
}

// 3. 从 sitemap.xml 获取 URL 作为补充/后备
function fetchSitemapUrls(baseUrl) {
  return new Promise((resolve) => {
    const sitemapUrl = `https://marketgraphic.cn/sitemap.xml`;
    https.get(sitemapUrl, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        const matches = data.match(/<loc>(.*?)<\/loc>/g);
        if (matches) {
          const urls = matches.map(m => {
            let rawUrl = m.replace(/<\/?loc>/g, '').trim();
            // 确保统一转换为当前绑定的 BASE_URL 域名格式
            return rawUrl.replace(/^https?:\/\/[^/]+/, baseUrl);
          });
          resolve(urls);
        } else {
          resolve([]);
        }
      });
    }).on('error', (err) => {
      console.warn('⚠️ 读取 sitemap.xml 异常:', err.message);
      resolve([]);
    });
  });
}

async function main() {
  console.log('====================================================');
  console.log('🚀 启动百度搜索资源平台 API 自动推送任务');
  console.log(`📌 百度平台绑定站点: ${SITE_PARAM}`);
  console.log(`🔗 推送基础域名: ${BASE_URL}`);
  console.log(`🎯 本次推送目标上限: ${PUSH_LIMIT} 条`);
  console.log(`⚙️  运行模式: ${isDryRun ? '【DRY-RUN 预览模式】(不发起请求)' : '【LIVE 实际推送模式】'}`);
  console.log('====================================================\n');

  let dbConnected = false;
  try {
    const pushQueue = []; // { url, type: 'static' | 'report' | 'news' | 'wiki' | 'sitemap', id?: string }
    const seenUrls = new Set();

    function addUrl(url, type, id) {
      if (!seenUrls.has(url) && pushQueue.length < PUSH_LIMIT) {
        seenUrls.add(url);
        pushQueue.push({ url, type, id });
      }
    }

    // 0. 支持手动传入指定 URL（如 node bin/push-to-baidu.js https://www.marketgraphic.cn/reports/xxx 或 /wiki/de-lighting）
    const explicitUrls = args.filter(a => !a.startsWith('--') && (a.startsWith('http') || a.startsWith('/')));
    if (explicitUrls.length > 0) {
      console.log(`🎯 检测到手动指定的 URL (${explicitUrls.length} 条):`);
      explicitUrls.forEach(raw => {
        const fullUrl = raw.startsWith('http') ? raw : `${BASE_URL}${raw.startsWith('/') ? '' : '/'}${raw}`;
        const matchReport = fullUrl.match(/\/reports\/([a-f0-9-]+)/i);
        const matchNews = fullUrl.match(/\/news\/([a-f0-9-]+)/i);
        const matchWiki = fullUrl.match(/\/wiki\/([a-z0-9-]+)/i);
        const type = matchReport ? 'report' : (matchNews ? 'news' : (matchWiki ? 'wiki' : 'custom'));
        const id = matchReport ? matchReport[1] : (matchNews ? matchNews[1] : (matchWiki ? matchWiki[1].toLowerCase() : undefined));
        addUrl(fullUrl, type, id);
      });
    }

    const includeStatic = args.includes('--include-static');

    // 1. 如果显式指定了 --include-static，才添加核心静态枢纽页（默认不添加，配额 100% 留给全新研报、百科与资讯）
    if (includeStatic && pushQueue.length < PUSH_LIMIT) {
      addUrl(`${BASE_URL}/`, 'static');
      addUrl(`${BASE_URL}/wiki`, 'static');
      addUrl(`${BASE_URL}/reports`, 'static');
      addUrl(`${BASE_URL}/news`, 'static');
      addUrl(`${BASE_URL}/guide`, 'static');
    }

    // 2. 若未手动指定 URL 且数据库可用，通过数据库进行精准优先级与增量分析
    let wikiTableAvailable = false;
    if (explicitUrls.length === 0 && pool) {
      try {
        // 自动确保所需字段存在
        await pool.query(`ALTER TABLE reports ADD COLUMN IF NOT EXISTS baidu_pushed_at TIMESTAMP WITH TIME ZONE;`);
        await pool.query(`ALTER TABLE news ADD COLUMN IF NOT EXISTS baidu_pushed_at TIMESTAMP WITH TIME ZONE;`);

        // 2.1 优先查询【从未推送过】的最新报告 (baidu_pushed_at IS NULL)
        if (pushQueue.length < PUSH_LIMIT) {
          const remainingQuota = PUSH_LIMIT - pushQueue.length;
          const unpushedReports = await pool.query(
            `SELECT id, created_at FROM reports 
             WHERE baidu_pushed_at IS NULL 
             ORDER BY created_at DESC 
             LIMIT $1`,
            [remainingQuota]
          );
          unpushedReports.rows.forEach(r => addUrl(`${BASE_URL}/reports/${r.id}`, 'report', r.id));
        }

        // 2.2 优先查询【从未推送过】的最新已发布行业百科（单独 try/catch 容错，避免表未迁移或无 DDL 权限阻断主流程）
        try {
          try {
            await pool.query(`ALTER TABLE wiki_entries ADD COLUMN IF NOT EXISTS baidu_pushed_at TIMESTAMP WITH TIME ZONE;`);
          } catch (alterErr) {
            console.warn(`ℹ️  跳过 wiki_entries DDL 检查: ${alterErr.message}`);
          }

          if (pushQueue.length < PUSH_LIMIT) {
            const remainingQuota = PUSH_LIMIT - pushQueue.length;
            const unpushedWiki = await pool.query(
              `SELECT id, slug, published_at FROM wiki_entries
               WHERE status = 'published' AND baidu_pushed_at IS NULL
               ORDER BY published_at DESC NULLS LAST, updated_at DESC
               LIMIT $1`,
              [remainingQuota]
            );
            wikiTableAvailable = true;
            unpushedWiki.rows.forEach(w => addUrl(`${BASE_URL}/wiki/${w.slug}`, 'wiki', w.id));
          } else {
            // 即使额度已满也探测表是否可读，以供后续状态标记使用
            await pool.query(`SELECT 1 FROM wiki_entries LIMIT 1`);
            wikiTableAvailable = true;
          }
        } catch (wikiErr) {
          console.warn(`ℹ️  wiki_entries 自动队列跳过: ${wikiErr.message}`);
        }

        // 2.3 优先查询【从未推送过】的最新已发布新闻资讯
        if (pushQueue.length < PUSH_LIMIT) {
          const remainingQuota = PUSH_LIMIT - pushQueue.length;
          const unpushedNews = await pool.query(
            `SELECT id, published_at FROM news 
             WHERE status = 'published' AND baidu_pushed_at IS NULL 
             ORDER BY published_at DESC 
             LIMIT $1`,
            [remainingQuota]
          );
          unpushedNews.rows.forEach(n => addUrl(`${BASE_URL}/news/${n.id}`, 'news', n.id));
        }

        // 2.4 额度未满：自动捞取【历史最久未推送】的存量报告进行轮询补充
        if (pushQueue.length < PUSH_LIMIT) {
          const remainingQuota = PUSH_LIMIT - pushQueue.length;
          const oldestPushedReports = await pool.query(
            `SELECT id, baidu_pushed_at FROM reports 
             WHERE baidu_pushed_at IS NOT NULL 
             ORDER BY baidu_pushed_at ASC, created_at DESC 
             LIMIT $1`,
            [remainingQuota]
          );
          oldestPushedReports.rows.forEach(r => addUrl(`${BASE_URL}/reports/${r.id}`, 'report', r.id));
        }

        // 2.5 额度未满：自动捞取【历史最久未推送】的存量行业百科进行轮询补充
        if (wikiTableAvailable && pushQueue.length < PUSH_LIMIT) {
          try {
            const remainingQuota = PUSH_LIMIT - pushQueue.length;
            const oldestPushedWiki = await pool.query(
              `SELECT id, slug, baidu_pushed_at FROM wiki_entries
               WHERE status = 'published' AND baidu_pushed_at IS NOT NULL
               ORDER BY baidu_pushed_at ASC, published_at DESC NULLS LAST
               LIMIT $1`,
              [remainingQuota]
            );
            oldestPushedWiki.rows.forEach(w => addUrl(`${BASE_URL}/wiki/${w.slug}`, 'wiki', w.id));
          } catch (wikiErr) {
            console.warn(`ℹ️  wiki_entries 存量轮询跳过: ${wikiErr.message}`);
          }
        }

        // 2.6 额度若仍未满：自动捞取【历史最久未推送】的存量资讯进行轮询补充
        if (pushQueue.length < PUSH_LIMIT) {
          const remainingQuota = PUSH_LIMIT - pushQueue.length;
          const oldestPushedNews = await pool.query(
            `SELECT id, baidu_pushed_at FROM news 
             WHERE status = 'published' AND baidu_pushed_at IS NOT NULL 
             ORDER BY baidu_pushed_at ASC, published_at DESC 
             LIMIT $1`,
            [remainingQuota]
          );
          oldestPushedNews.rows.forEach(n => addUrl(`${BASE_URL}/news/${n.id}`, 'news', n.id));
        }

        dbConnected = true;
      } catch (dbErr) {
        console.warn(`ℹ️  数据库直连提示: ${dbErr.message}，切换为从站点 Sitemap 自动补充 URL`);
      }
    }

    // 3. 如果数据库未连上或待推送数量未满上限，通过 Sitemap 补充
    if (pushQueue.length < PUSH_LIMIT) {
      const sitemapUrls = await fetchSitemapUrls(BASE_URL);
      sitemapUrls.forEach(url => addUrl(url, 'sitemap'));
    }

    console.log(`📋 待推送 URL 汇总 (共计 ${pushQueue.length} 条):`);
    pushQueue.forEach((item, idx) => {
      console.log(`   [${idx + 1}] [${item.type.toUpperCase()}] ${item.url}`);
    });
    console.log('');

    if (pushQueue.length === 0) {
      console.log('ℹ️  当前没有需要推送的 URL，任务结束。');
      return;
    }

    if (isDryRun) {
      console.log('🔍 [DRY-RUN] 预览完成，未向百度发送请求，未修改数据库。');
      return;
    }

    // 4. 执行实际推送（支持超出配额时自适应递减重试）
    let activeQueue = [...pushQueue];
    let result = null;
    let pushSuccess = false;

    while (activeQueue.length > 0) {
      const urlsToPush = activeQueue.map(item => item.url);
      console.log(`📡 尝试向百度接口推送 ${urlsToPush.length} 条 URL...`);
      result = await postUrlsToBaidu(SITE_PARAM, TOKEN, urlsToPush);

      if (result.data && result.data.success !== undefined) {
        pushSuccess = true;
        console.log(`\n📬 百度接口响应结果 (HTTP ${result.statusCode}):`);
        console.log(JSON.stringify(result.data, null, 2));
        console.log(`\n🎉 推送成功！本次成功接收: ${result.data.success} 条，今日剩余配额: ${result.data.remain} 条`);
        break;
      } else if (result.data && result.data.message === 'over quota') {
        if (activeQueue.length > 1) {
          const nextCount = Math.floor(activeQueue.length / 2);
          console.warn(`⚠️ 提交 ${activeQueue.length} 条超过百度当日剩余配额，正在降级尝试提交前 ${nextCount} 条...`);
          activeQueue = activeQueue.slice(0, nextCount);
        } else {
          console.error(`\n❌ 百度当日全部推送配额已耗尽 (配额为 0 条)。`);
          console.log(`💡 提示：百度 API 提交配额会在每日 00:00 自动重置，定时脚本将在明天凌晨自动恢复推送！`);
          break;
        }
      } else {
        console.error(`\n❌ 百度接口返回错误:`, result.data || result.raw);
        break;
      }
    }

    // 5. 更新已推送记录的时间戳 (若数据库连接可用且推送成功)
    if (pushSuccess && pool && (dbConnected || explicitUrls.length > 0)) {
      const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const reportIds = activeQueue.filter(i => i.type === 'report' && i.id).map(i => i.id);
      const newsIds = activeQueue.filter(i => i.type === 'news' && i.id).map(i => i.id);
      const wikiItems = activeQueue.filter(i => i.type === 'wiki' && i.id);
      const wikiIds = wikiItems.filter(i => UUID_REGEX.test(i.id)).map(i => i.id);
      const wikiSlugs = wikiItems.filter(i => !UUID_REGEX.test(i.id)).map(i => i.id);

      if (reportIds.length > 0) {
        try {
          await pool.query(
            `UPDATE reports SET baidu_pushed_at = NOW() WHERE id = ANY($1::uuid[])`,
            [reportIds]
          );
          console.log(`✅ 已更新 ${reportIds.length} 篇报告的 baidu_pushed_at 时间戳`);
        } catch (err) {
          console.warn(`ℹ️  更新 reports.baidu_pushed_at 失败: ${err.message}`);
        }
      }

      if (newsIds.length > 0) {
        try {
          await pool.query(
            `UPDATE news SET baidu_pushed_at = NOW() WHERE id = ANY($1::uuid[])`,
            [newsIds]
          );
          console.log(`✅ 已更新 ${newsIds.length} 条资讯的 baidu_pushed_at 时间戳`);
        } catch (err) {
          console.warn(`ℹ️  更新 news.baidu_pushed_at 失败: ${err.message}`);
        }
      }

      if (wikiIds.length > 0 || wikiSlugs.length > 0) {
        try {
          await pool.query(`ALTER TABLE wiki_entries ADD COLUMN IF NOT EXISTS baidu_pushed_at TIMESTAMP WITH TIME ZONE;`);
          if (wikiIds.length > 0) {
            await pool.query(
              `UPDATE wiki_entries SET baidu_pushed_at = NOW() WHERE id = ANY($1::uuid[])`,
              [wikiIds]
            );
            console.log(`✅ 已更新 ${wikiIds.length} 篇行业百科 (ID) 的 baidu_pushed_at 时间戳`);
          }
          if (wikiSlugs.length > 0) {
            await pool.query(
              `UPDATE wiki_entries SET baidu_pushed_at = NOW() WHERE slug = ANY($1::text[])`,
              [wikiSlugs]
            );
            console.log(`✅ 已更新 ${wikiSlugs.length} 篇行业百科 (Slug) 的 baidu_pushed_at 时间戳`);
          }
        } catch (err) {
          console.warn(`ℹ️  更新 wiki_entries.baidu_pushed_at 失败: ${err.message}`);
        }
      }
    }

  } catch (error) {
    console.error('❌ 执行百度推送任务异常:', error);
  } finally {
    if (pool) {
      try {
        await pool.end();
      } catch (_) {}
    }
    console.log('\n🏁 任务已退出。');
  }
}

main();
