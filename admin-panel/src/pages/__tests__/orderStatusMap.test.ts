// The status dialog offers only the moves the SERVER allows. This keeps the
// panel's map in step with backend/src/utils/orderStatus.ts — if someone
// changes one and not the other, the dialog would again offer a status the
// server refuses (or hide one it accepts).
import fs from 'fs';
import path from 'path';
import { moveNeeds, NEXT_ORDER_STATUSES } from '@/lib/orderStatus';

function serverMap(name: string): Record<string, string[]> {
  const file = path.join(__dirname, '..', '..', '..', '..', 'backend', 'src', 'utils', 'orderStatus.ts');
  const src = fs.readFileSync(file, 'utf8');
  const start = src.indexOf(`export const ${name}`);
  const body = src.slice(src.indexOf('{', start) + 1, src.indexOf('};', start));
  const map: Record<string, string[]> = {};
  for (const m of body.matchAll(/^\s*([a-z_]+):\s*\[([^\]]*)\]/gm)) {
    map[m[1]] = m[2].split(',').map((s) => s.trim().replace(/['"]/g, '')).filter(Boolean);
  }
  return map;
}

describe('order status list', () => {
  it('offers exactly the moves the server allows the office', () => {
    const server = serverMap('OFFICE_ORDER_MOVES');
    expect(Object.keys(server).length).toBeGreaterThanOrEqual(7);
    for (const [from, to] of Object.entries(NEXT_ORDER_STATUSES)) {
      expect({ from, to: [...to].sort() }).toEqual({ from, to: [...(server[from] || [])].sort() });
    }
  });

  it('every reason it can offer is one the server knows', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'backend', 'src', 'utils', 'orderStatusReasons.ts'), 'utf8');
    const orders = [{ riderId: 'r1' }, { riderId: undefined }];
    const offered = new Set<string>();
    for (const [from, to] of Object.entries(NEXT_ORDER_STATUSES)) {
      for (const t of to) for (const o of orders) {
        moveNeeds({ ...o, ocpId: undefined, status: from as never }, t).reasons.forEach((r) => offered.add(r.code));
      }
    }
    expect(offered.size).toBeGreaterThan(8);
    for (const code of offered) expect(src).toMatch(new RegExp(`\\b${code}\\b`));
  });

  const from = (status: string, over = {}) => ({ status: status as never, riderId: undefined, ocpId: undefined, ...over });
  it('a plain step forward, skipping others, asks nothing', () => {
    expect(moveNeeds(from('pending'), 'ready_for_pickup')).toMatchObject({ direct: true, reasons: [] });
  });
  it('cancelling always asks why; on the road it also asks where the goods are', () => {
    expect(moveNeeds(from('pending'), 'cancelled')).toMatchObject({ direct: false, goods: null });
    expect(moveNeeds(from('pending'), 'cancelled').reasons.map((r) => r.code)).toEqual(
      expect.arrayContaining(['customer_asked', 'placed_by_mistake'])
    );
    expect(moveNeeds(from('out_for_delivery', { riderId: 'r1' }), 'cancelled').goods).toBe('ask');
    expect(moveNeeds(from('out_for_delivery', { riderId: 'r1' }), 'ready_for_pickup').goods).toBe('must_be_back');
  });
  it('"delivered" is never one silent click, and says why when the order never went out', () => {
    expect(moveNeeds(from('out_for_delivery', { riderId: 'r1' }), 'delivered')).toMatchObject({ direct: false, reasons: [], goods: null });
    expect(moveNeeds(from('confirmed'), 'delivered').reasons.length).toBeGreaterThan(0);
  });
  it('out for delivery needs somebody to carry it; going back needs a reason; cancelled is final', () => {
    expect(moveNeeds(from('ready_for_pickup'), 'out_for_delivery').rider).toBe(true);
    expect(moveNeeds(from('ready_for_pickup', { riderId: 'r1' }), 'out_for_delivery')).toMatchObject({ rider: false, direct: true });
    expect(moveNeeds(from('ready_for_pickup'), 'confirmed').reasons.length).toBeGreaterThan(0);
    expect(moveNeeds(from('delivered'), 'ready_for_pickup').reasons.length).toBeGreaterThan(0);
    expect(NEXT_ORDER_STATUSES.cancelled).toEqual([]);
  });
});
