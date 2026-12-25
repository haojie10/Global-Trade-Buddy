import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  buildContentAddressedFileName,
  isContentAddressedFile,
  filterDeletableLegacyFiles,
  uploadImageWithCosClient,
  clearUploadedKeyCache,
} from '../lib/storage';

describe('buildContentAddressedFileName & isContentAddressedFile', () => {
  it('相同字节内容生成完全一致的 img_sha256_ 文件名，不同内容生成不同文件名', () => {
    const bufA1 = Buffer.from('same-logo-bytes');
    const bufA2 = Buffer.from('same-logo-bytes');
    const bufB = Buffer.from('different-logo-bytes');

    const nameA1 = buildContentAddressedFileName(bufA1, 'image/png');
    const nameA2 = buildContentAddressedFileName(bufA2, 'image/png');
    const nameB = buildContentAddressedFileName(bufB, 'image/png');

    expect(nameA1).toBe(nameA2);
    expect(nameA1).not.toBe(nameB);
    expect(nameA1).toMatch(/^img_sha256_[a-f0-9]{32}\.png$/);
    expect(isContentAddressedFile(nameA1)).toBe(true);
  });

  it('正确规范化扩展名并区分旧版随机文件名与哈希文件名', () => {
    const buf = Buffer.from('test');
    expect(buildContentAddressedFileName(buf, 'image/jpeg')).toMatch(/\.jpeg$/);
    expect(buildContentAddressedFileName(buf, 'image/svg+xml')).toMatch(/\.svg$/);
    expect(buildContentAddressedFileName(buf, 'image/webp')).toMatch(/\.webp$/);

    expect(isContentAddressedFile('img_sha256_0123456789abcdef0123456789abcdef.png')).toBe(true);
    expect(isContentAddressedFile('img_1789983718995_180.png')).toBe(false);
  });

  it('filterDeletableLegacyFiles 过滤掉共享哈希图片，仅放行旧版独占随机图片', () => {
    const input = [
      'img_1789983718995_180.png',
      'img_sha256_0123456789abcdef0123456789abcdef.png',
      'img_1786851526492_441.jpeg',
    ];
    expect(filterDeletableLegacyFiles(input)).toEqual([
      'img_1789983718995_180.png',
      'img_1786851526492_441.jpeg',
    ]);
  });
});

describe('uploadImageWithCosClient — 内容哈希去重上传', () => {
  beforeEach(() => {
    clearUploadedKeyCache();
  });

  afterEach(() => {
    clearUploadedKeyCache();
  });

  it('COS 中不存在 (404) 时执行 putObject，随后相同内容命中进程缓存零 COS 请求', async () => {
    const headObject = vi.fn((_p, cb) => cb({ statusCode: 404 }));
    const putObject = vi.fn((_p, cb) => cb(null, { statusCode: 200 }));
    const cos = { headObject, putObject };
    const buf = Buffer.from('brand-logo-png');

    const url1 = await uploadImageWithCosClient(cos, 'my-bucket', 'ap-shanghai', buf, 'image/png');
    const url2 = await uploadImageWithCosClient(cos, 'my-bucket', 'ap-shanghai', buf, 'image/png');

    expect(url1).toBe(url2);
    expect(url1).toMatch(/^https:\/\/my-bucket\.cos\.ap-shanghai\.myqcloud\.com\/report-images\/img_sha256_[a-f0-9]{32}\.png$/);
    expect(headObject).toHaveBeenCalledTimes(1);
    expect(putObject).toHaveBeenCalledTimes(1);
  });

  it('进程冷启动但 COS 已存在 (headObject 200) 时直接复用，跳过 putObject', async () => {
    const headObject = vi.fn((_p, cb) => cb(null, { statusCode: 200 }));
    const putObject = vi.fn((_p, cb) => cb(null, { statusCode: 200 }));
    const cos = { headObject, putObject };
    const buf = Buffer.from('already-in-cos-logo');

    const url = await uploadImageWithCosClient(cos, 'my-bucket', 'ap-shanghai', buf, 'image/png');
    expect(url).toContain('/report-images/img_sha256_');
    expect(headObject).toHaveBeenCalledTimes(1);
    expect(putObject).not.toHaveBeenCalled();
  });

  it('headObject 出现网络/权限异常时降级直接 putObject 兜底，不阻断发布', async () => {
    const headObject = vi.fn((_p, cb) => cb({ statusCode: 500, message: 'transient' }));
    const putObject = vi.fn((_p, cb) => cb(null, { statusCode: 200 }));
    const cos = { headObject, putObject };
    const buf = Buffer.from('fallback-put');

    const url = await uploadImageWithCosClient(cos, 'my-bucket', 'ap-shanghai', buf, 'image/jpeg');
    expect(url).toMatch(/\.jpeg$/);
    expect(headObject).toHaveBeenCalledTimes(1);
    expect(putObject).toHaveBeenCalledTimes(1);
  });
});
