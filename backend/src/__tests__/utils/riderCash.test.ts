import {
  allocateOldestFirst, attaCashJoin, orderCashJoin, owedPaisa, parseCashAmount, rsText, toPaisa, type CashLine,
} from '../../utils/riderCash';

jest.mock('../../config/database', () => ({ query: jest.fn() }));

const line = (id: string, owed: number, kind: CashLine['kind'] = 'order'): CashLine => ({ kind, id, owed, at: null });

describe('allocateOldestFirst', () => {
  const lines = [line('a', 33333), line('b', 0), line('c', 7), line('d', 65045, 'atta')];

  it('everything received closes every delivery, those with nothing to pay too', () => {
    expect(allocateOldestFirst(lines, owedPaisa(lines))).toEqual([
      { kind: 'order', id: 'a', amount: 33333, closes: true },
      { kind: 'order', id: 'b', amount: 0, closes: true },
      { kind: 'order', id: 'c', amount: 7, closes: true },
      { kind: 'atta', id: 'd', amount: 65045, closes: true },
    ]);
  });

  it('a part goes to the oldest first and leaves only the last one reached open', () => {
    const out = allocateOldestFirst(lines, 33341);
    expect(out.map((l) => [l.id, l.amount, l.closes])).toEqual([['a', 33333, true], ['b', 0, true], ['c', 7, true], ['d', 1, false]]);
    const less = allocateOldestFirst(lines, 100);
    expect(less.map((l) => [l.id, l.amount, l.closes])).toEqual([['a', 100, false], ['b', 0, true]]);
  });

  it('the lines always add up to exactly what was received', () => {
    for (let received = 1; received <= owedPaisa(lines); received += 977) {
      const out = allocateOldestFirst(lines, received);
      expect(out.reduce((a, l) => a + l.amount, 0)).toBe(received);
      expect(out.filter((l) => !l.closes).length).toBeLessThanOrEqual(1);
      expect(out.every((l) => l.amount > 0 || l.closes)).toBe(true);
    }
  });

  it('never takes more than what is owed', () => {
    expect(() => allocateOldestFirst(lines, owedPaisa(lines) + 1)).toThrow('more than what is owed');
  });
});

describe('amounts', () => {
  it('reads what people type and refuses the rest', () => {
    expect(parseCashAmount('1200')).toBe(1200);
    expect(parseCashAmount(' 99.5 ')).toBe(99.5);
    expect(parseCashAmount(0.01)).toBe(0.01);
    for (const bad of ['', '0', 0, -1, '-5', 'abc', '1,200', 1.234, '1e3', NaN, Infinity, 10_000_001, null, undefined, {}]) {
      expect(parseCashAmount(bad)).toBeNull();
    }
  });

  it('paisa has no float dust', () => {
    expect(toPaisa('0.1') + toPaisa('0.2')).toBe(toPaisa('0.3'));
    expect(toPaisa(1249.99)).toBe(124999);
    expect(toPaisa(null)).toBe(0);
  });

  it('writes rupees the way people read them', () => {
    expect(rsText(1250)).toBe('Rs 1,250');
    expect(rsText(1250.5)).toBe('Rs 1,250.50');
  });
});

describe('before migration 82', () => {
  const old = { settlements: true, atta: true, partial: false, officeCash: true };
  it('any line still means "settled" and the new column is not read', () => {
    expect(orderCashJoin(old)).toContain('BOOL_OR(TRUE)');
    expect(orderCashJoin(old) + attaCashJoin(old)).not.toContain('closes');
    expect(orderCashJoin({ ...old, partial: true })).toContain('BOOL_OR(l.closes)');
    expect(orderCashJoin({ ...old, settlements: false })).not.toContain('rider_cash_settlement');
  });
});
