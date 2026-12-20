/**
 * 首页「固定视口 + 滚动叙事」时间轴（纯函数，便于测试）
 *
 * 单位：vh —— 滚动距离 / 一屏高度。所有阈值集中在这里，
 * pages/index.tsx 的渲染循环、吸附锚点与右侧步骤导航都从这里读取，避免多处魔法数字不一致。
 *
 * 节奏设计原则：按内容密度分配滚动距离。
 *  - 第 1 幕内容最轻：只停留 25vh，并配合滚动联动的轻微位移，避免「滚了没反应」
 *  - 第 2 幕 3 张能力卡片最重：每张 70~75vh，并各自设置吸附点（scroll-snap-stop: always），保证每张至少停一次
 *  - 第 3 幕知识图谱：停留 90vh，直到会员区从底部升起时才整体淡出
 */

export interface SectionRange {
  /** 开始淡入 */
  start: number;
  /** 完全可见 */
  activeStart: number;
  /** 开始淡出 */
  activeEnd: number;
  /** 完全消失 */
  end: number;
}

export const HOME_TIMELINE = {
  act1: { start: 0, activeStart: 0, activeEnd: 25, end: 50 } as SectionRange,
  act2: { start: 50, activeStart: 70, activeEnd: 290, end: 310 } as SectionRange,
  /** 第 2 幕内卡片切换点：[卡1→卡2, 卡2→卡3] */
  cardSwitchAt: [140, 215] as const,
  act3: { start: 310, activeStart: 330, activeEnd: 480, end: 481 } as SectionRange,
  /** 固定叙事层整体淡出（与会员区从底部升起同步） */
  viewportExit: { start: 420, end: 480 },
  /** 叙事段总高度（vh）= 会员区在文档中的起始位置 */
  storyLength: 520,
};

export type HomeSnapId = 'panorama' | 'card-0' | 'card-1' | 'card-2' | 'knowledge';

/** 吸附点：每个都落在对应内容「完全可见」的区间内 */
export const HOME_SNAP_POINTS: { id: HomeSnapId; at: number; step: 1 | 2 | 3 }[] = [
  { id: 'panorama', at: 0, step: 1 },
  { id: 'card-0', at: 90, step: 2 },
  { id: 'card-1', at: 165, step: 2 },
  { id: 'card-2', at: 240, step: 2 },
  { id: 'knowledge', at: 345, step: 3 },
];

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export function getSectionVisual(p: number, r: SectionRange): { opacity: number; translateY: number } {
  if (p < r.start) return { opacity: 0, translateY: 24 };
  if (p > r.end) return { opacity: 0, translateY: -24 };
  if (p < r.activeStart) {
    const t = clamp01((p - r.start) / Math.max(0.01, r.activeStart - r.start));
    return { opacity: t, translateY: 24 * (1 - t) };
  }
  if (p <= r.activeEnd) return { opacity: 1, translateY: 0 };
  const t = clamp01((p - r.activeEnd) / Math.max(0.01, r.end - r.activeEnd));
  return { opacity: 1 - t, translateY: -24 * t };
}

export function getFeatureIndex(p: number): 0 | 1 | 2 {
  const [a, b] = HOME_TIMELINE.cardSwitchAt;
  if (p < a) return 0;
  if (p < b) return 1;
  return 2;
}

/**
 * 叙事层淡出区间。maxP = 页面可滚动到的最大进度（vh）：
 * 会员区 + Footer 不足一屏时，页面到底早于 viewportExit.end，需要把淡出压缩到底部前完成，
 * 否则固定层会半透明地残留在会员区后面。
 */
export function getViewportExitRange(maxP: number = Infinity): { start: number; end: number } {
  const { viewportExit, act3 } = HOME_TIMELINE;
  const end = Math.max(act3.activeStart + 20, Math.min(viewportExit.end, maxP));
  const start = Math.max(act3.activeStart + 10, Math.min(viewportExit.start, end - 20));
  return { start, end };
}

export function getHomeStep(p: number, maxP: number = Infinity): 1 | 2 | 3 | 4 {
  const { act1, act2 } = HOME_TIMELINE;
  const exit = getViewportExitRange(maxP);
  if (p < act1.end) return 1;
  if (p < act2.end) return 2;
  if (p < (exit.start + exit.end) / 2) return 3;
  return 4;
}

/** 0 = 叙事层完全可见，1 = 完全淡出 */
export function getViewportExit(p: number, maxP: number = Infinity): number {
  const { start, end } = getViewportExitRange(maxP);
  return clamp01((p - start) / (end - start));
}

/** 第 1 幕停留期内的滚动联动进度（0~1），用于给首屏即时反馈 */
export function getHeroProgress(p: number): number {
  return clamp01(p / HOME_TIMELINE.act1.end);
}
