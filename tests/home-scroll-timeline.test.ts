import { describe, it, expect } from 'vitest';
import {
  HOME_TIMELINE,
  HOME_SNAP_POINTS,
  getHomeStep,
  getFeatureIndex,
  getSectionVisual,
  getViewportExit,
} from '../lib/home-scroll-timeline';

describe('首页滚动叙事时间轴 (home-scroll-timeline)', () => {
  it('吸附点严格递增，且每个吸附点都落在对应内容的完全可见区间内', () => {
    const pts = HOME_SNAP_POINTS.map((p) => p.at);
    for (let i = 1; i < pts.length; i++) expect(pts[i]).toBeGreaterThan(pts[i - 1]);

    const { act1, act2, act3 } = HOME_TIMELINE;
    const [s1, c0, c1, c2, s3] = HOME_SNAP_POINTS;
    expect(getSectionVisual(s1.at, act1).opacity).toBe(1);
    for (const p of [c0, c1, c2]) expect(getSectionVisual(p.at, act2).opacity).toBe(1);
    expect(getSectionVisual(s3.at, act3).opacity).toBe(1);
    expect(getViewportExit(s3.at)).toBe(0);
  });

  it('三张能力卡片在各自吸附点上分别激活', () => {
    const [, c0, c1, c2] = HOME_SNAP_POINTS;
    expect(getFeatureIndex(c0.at)).toBe(0);
    expect(getFeatureIndex(c1.at)).toBe(1);
    expect(getFeatureIndex(c2.at)).toBe(2);
  });

  it('每张卡片分到的滚动距离不少于 60vh（旧版仅 15~43vh）', () => {
    const { cardSwitchAt, act2 } = HOME_TIMELINE;
    const bounds = [act2.activeStart, ...cardSwitchAt, act2.activeEnd];
    for (let i = 1; i < bounds.length; i++) {
      expect(bounds[i] - bounds[i - 1]).toBeGreaterThanOrEqual(60);
    }
  });

  it('第一屏停留不超过 30vh，避免「滚了没反应」', () => {
    expect(HOME_TIMELINE.act1.activeEnd).toBeLessThanOrEqual(30);
  });

  it('步骤指示器随进度从 1 走到 4', () => {
    expect(getHomeStep(0)).toBe(1);
    expect(getHomeStep(HOME_SNAP_POINTS[1].at)).toBe(2);
    expect(getHomeStep(HOME_SNAP_POINTS[4].at)).toBe(3);
    expect(getHomeStep(HOME_TIMELINE.storyLength)).toBe(4);
  });

  it('淡入淡出区间内透明度单调变化，区间外为 0', () => {
    const { act2 } = HOME_TIMELINE;
    expect(getSectionVisual(act2.start - 1, act2).opacity).toBe(0);
    const mid = getSectionVisual((act2.start + act2.activeStart) / 2, act2);
    expect(mid.opacity).toBeGreaterThan(0);
    expect(mid.opacity).toBeLessThan(1);
    expect(getSectionVisual(act2.end + 1, act2).opacity).toBe(0);
  });

  it('固定叙事层在会员区升起时才淡出，结束时完全隐藏', () => {
    expect(getViewportExit(HOME_TIMELINE.viewportExit.start - 1)).toBe(0);
    expect(getViewportExit(HOME_TIMELINE.viewportExit.end)).toBe(1);
    expect(HOME_TIMELINE.viewportExit.start).toBeGreaterThan(HOME_TIMELINE.act3.activeStart);
  });

  it('会员区不足一屏、页面提前到底时，叙事层仍在到底前完全淡出、步骤进入第 4 幕', () => {
    // 实测 1440x900：会员区+Footer 仅 300px，最大进度约 454vh
    const maxP = 454;
    expect(getViewportExit(maxP, maxP)).toBe(1);
    expect(getHomeStep(maxP, maxP)).toBe(4);
    expect(getViewportExit(HOME_SNAP_POINTS[4].at, maxP)).toBe(0);
    expect(getHomeStep(HOME_SNAP_POINTS[4].at, maxP)).toBe(3);
  });
});
