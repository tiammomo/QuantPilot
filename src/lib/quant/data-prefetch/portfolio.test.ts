import { describe, expect, it } from 'vitest';
import { buildHoldingRows } from './portfolio';

describe('data-prefetch portfolio holdings', () => {
  it('sets market_value to null when shares are unconfirmed instead of fabricating a synthetic value', () => {
    const rows = buildHoldingRows([
      { symbol: '600519', name: '贵州茅台', quote: { symbol: '600519', price: 1500 } },
      { symbol: '300750', name: '宁德时代', quote: { symbol: '300750', price: 200 } },
    ]);

    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.shares).toBeNull();
      expect(row.market_value).toBeNull();
      expect(row.weight).toBe(50);
    }
    expect(rows[0].current_price).toBe(1500);
    expect(rows[1].current_price).toBe(200);
  });
});
