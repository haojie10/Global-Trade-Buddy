import { describe, it, expect } from 'vitest';
import {
  GUIDE_ASSET_BASE,
  GUIDE_CHECKLIST,
  GUIDE_FAQS,
  GUIDE_FULL_COURSE,
  GUIDE_LESSONS,
  GUIDE_WORKFLOWS,
  getGuideImageUrl,
  getGuidePosterUrl,
  getGuideVideoUrl,
} from '../lib/guide-data';

describe('使用指南数据与 COS 资源配置 (guide-data)', () => {
  it('包含完整的 10 节分课且课次顺序连续', () => {
    expect(GUIDE_LESSONS).toHaveLength(10);
    GUIDE_LESSONS.forEach((lesson, idx) => {
      expect(lesson.no).toBe(idx + 1);
      expect(lesson.title.length).toBeGreaterThan(0);
      expect(lesson.bullets.length).toBeGreaterThanOrEqual(3);
      expect(lesson.cta.label.length).toBeGreaterThan(0);
    });
  });

  it('所有视频、封面图与截图 URL 均指向腾讯云 COS guide-assets/ 且格式合法', () => {
    expect(GUIDE_ASSET_BASE).toMatch(/^https:\/\/.+\/guide-assets$/);
    expect(getGuideVideoUrl(GUIDE_FULL_COURSE.id, 'h')).toBe(
      `${GUIDE_ASSET_BASE}/videos/h/00-full-course.mp4`
    );
    expect(getGuideVideoUrl(GUIDE_FULL_COURSE.id, 'v')).toBe(
      `${GUIDE_ASSET_BASE}/videos/v/00-full-course.mp4`
    );
    expect(getGuidePosterUrl('01-overview', 'h')).toBe(
      `${GUIDE_ASSET_BASE}/posters/h/01-overview.jpg`
    );
    expect(getGuideImageUrl('home_hero.jpg')).toBe(
      `${GUIDE_ASSET_BASE}/images/home_hero.jpg`
    );
  });

  it('3 条实战工作流引用的课程 ID 均真实存在', () => {
    const lessonIds = new Set(GUIDE_LESSONS.map((l) => l.id));
    expect(GUIDE_WORKFLOWS).toHaveLength(3);
    for (const wf of GUIDE_WORKFLOWS) {
      for (const st of wf.steps) {
        expect(lessonIds.has(st.lessonId)).toBe(true);
      }
    }
  });

  it('包含新手上手清单与高频 FAQ', () => {
    expect(GUIDE_CHECKLIST.length).toBeGreaterThanOrEqual(5);
    expect(GUIDE_FAQS.length).toBeGreaterThanOrEqual(6);
  });
});
