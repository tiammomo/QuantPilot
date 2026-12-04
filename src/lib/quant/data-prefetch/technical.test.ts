import { describe, expect, it } from 'vitest';
import { calculateMetrics } from './technical';

function barsFromCloses(closes: number[]) {
  return closes.map((close, index) => ({
    date: `2026-01-${String(index + 1).padStart(2, '0')}`,
    close,
    high: close,
    low: close,
    volume: 1000,
    amount: 10000,
  }));
}

describe('data-prefetch technical financial math', () => {
  it('returns null for moving averages and window returns when sample length is insufficient', () => {
    const metrics = calculateMetrics({ bars: barsFromCloses([10, 11, 12, 13]) });
    expect(metrics.ma5).toBeNull();
    expect(metrics.ma10).toBeNull();
    expect(metrics.ma20).toBeNull();
    expect(metrics.ma60).toBeNull();
    expect(metrics.return20d).toBeNull();
    expect(metrics.return60d).toBeNull();
    expect(metrics.return120d).toBeNull();
    expect(metrics.periodReturn).toBe(30);
  });

  it('requires strictly more than windowSize closes for window returns and at least window closes for MAs', () => {
    const twentyCloses = Array.from({ length: 20 }, (_, i) => 100 + i);
    const metrics20 = calculateMetrics({ bars: barsFromCloses(twentyCloses) });
    expect(metrics20.ma5).toBe(117);
    expect(metrics20.ma10).toBe(114.5);
    expect(metrics20.ma20).toBe(109.5);
    expect(metrics20.ma60).toBeNull();
    expect(metrics20.return20d).toBeNull();

    const twentyOneCloses = Array.from({ length: 21 }, (_, i) => 100 + i);
    const metrics21 = calculateMetrics({ bars: barsFromCloses(twentyOneCloses) });
    expect(metrics21.return20d).toBe(20);
    expect(metrics21.return60d).toBeNull();
  });

  it('computes volatility20d strictly from the last 20 returns and returns null if fewer than 2 returns exist', () => {
    expect(calculateMetrics({ bars: barsFromCloses([100]) }).volatility20d).toBeNull();
    expect(calculateMetrics({ bars: barsFromCloses([100, 105]) }).volatility20d).toBeNull();
    expect(calculateMetrics({ bars: barsFromCloses([100, 105, 100]) }).volatility20d).toEqual(
      expect.any(Number),
    );

    // Wild volatility in early history followed by 21 completely flat closes (20 zero returns)
    const closes = [100, 200, 50, 150, 75, ...Array.from({ length: 21 }, () => 100)];
    const metrics = calculateMetrics({ bars: barsFromCloses(closes) });
    expect(metrics.volatility20d).toBe(0);
  });
});
