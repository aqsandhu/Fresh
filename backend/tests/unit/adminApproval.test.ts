// ============================================================================
// TWO-PERSON APPROVAL — the shared high-value money/stock sign-off primitive
// (utils/adminApproval) that backs free-order, refund, and stock controls.
// ============================================================================

import { jest } from '@jest/globals';

// Migration-60 probe: default ON for these tests; one test turns it off.
let logReady = true;
jest.mock('@/config/controlsSchema', () => ({
  hasApprovalValueLog: async () => logReady,
}));

import { approvalForValue, verifySecondApprover, APPROVAL_VALUE_THRESHOLD } from '@/utils/adminApproval';
import { query } from '@/config/database';

const fakeReq = (over: any = {}) => ({ user: { id: 'admin-self' }, body: {}, ...over }) as any;

describe('approvalForValue', () => {
  it('does not require a second admin below the threshold (no log table yet)', async () => {
    logReady = false;
    const client = { query: jest.fn() } as any;
    const out = await approvalForValue(client, fakeReq(), APPROVAL_VALUE_THRESHOLD - 1);
    expect(out).toEqual({ approvedBy: null, approvedAt: null });
    expect(client.query).not.toHaveBeenCalled();
    logReady = true;
  });

  it('logs a small value-out action without asking for approval', async () => {
    const client = { query: jest.fn<any>().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ total: '0' }] }).mockResolvedValue({ rows: [] }) } as any;
    const out = await approvalForValue(client, fakeReq(), 1000, { kind: 'waste' });
    expect(out.approvedBy).toBeNull();
    expect(String(client.query.mock.calls[2][0])).toContain('INSERT INTO approval_value_log');
    expect(client.query.mock.calls[2][1]).toEqual(['admin-self', 'waste', 1000, null]);
  });

  it('J9: the day total is read under a per-admin lock (actions sent at once cannot all see "0")', async () => {
    const client = { query: jest.fn<any>().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ total: '0' }] }).mockResolvedValue({ rows: [] }) } as any;
    await approvalForValue(client, fakeReq(), 1000, { kind: 'waste' });
    expect(String(client.query.mock.calls[0][0])).toContain('pg_advisory_xact_lock');
    expect(client.query.mock.calls[0][1]).toEqual(['admin-self']);
    expect(String(client.query.mock.calls[1][0])).toContain('FROM approval_value_log');
  });

  it('salami-slicing: small actions that add up past the DAILY limit need a second admin', async () => {
    const already = APPROVAL_VALUE_THRESHOLD - 100; // today's un-approved total so far
    const client = { query: jest.fn<any>().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ total: String(already) }] }) } as any;
    await expect(approvalForValue(client, fakeReq({ body: {} }), 200, { kind: 'convert' }))
      .rejects.toMatchObject({ http: 400, message: expect.stringContaining('per day') });
  });

  it('requires approver phone + password at/above the threshold', async () => {
    const client = { query: jest.fn() } as any;
    await expect(approvalForValue(client, fakeReq({ body: {} }), APPROVAL_VALUE_THRESHOLD))
      .rejects.toMatchObject({ http: 400 });
  });
});

describe('verifySecondApprover', () => {
  it('rejects an invalid approver phone (400)', async () => {
    const client = { query: jest.fn() } as any;
    await expect(verifySecondApprover(client, fakeReq(), 'not-a-phone', 'pw'))
      .rejects.toMatchObject({ http: 400 });
  });

  // 400, not 401: a wrong approver password must not look like an expired
  // session (the admin panel logs the acting admin out on 401).
  it('rejects when no matching active admin is found (400)', async () => {
    const client = { query: jest.fn<any>().mockResolvedValue({ rows: [] }) } as any;
    await expect(verifySecondApprover(client, fakeReq(), '03001234567', 'pw'))
      .rejects.toMatchObject({ http: 400 });
  });

  it('requires login (401) when there is no acting admin', async () => {
    const client = { query: jest.fn() } as any;
    await expect(verifySecondApprover(client, fakeReq({ user: undefined }), '03001234567', 'pw'))
      .rejects.toMatchObject({ http: 401 });
  });
});

// Owner's decision (Q7): only an approval code from the approver's own device.
// S3 (8 Dec 2026): the try is counted (autocommit UPDATE … attempts + 1) BEFORE
// the code is compared, so the open codes now come from that UPDATE.
const CITY = '11111111-1111-4111-8111-111111111111';
const OTHER_CITY = '22222222-2222-4222-8222-222222222222';
const mockAutocommit = query as jest.MockedFunction<typeof query>;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const bcrypt = require('bcryptjs');
const cityReq = (over: any = {}) => fakeReq({ cityScope: { cityId: CITY, cityName: 'Gujrat', unrestricted: false, dbReady: true }, ...over });
const approver = (over: any = {}) => ({
  id: 'approver-1', role: 'admin', city_id: CITY, can_decide: true,
  password_hash: bcrypt.hashSync('Approver123', 4), ...over,
});
const clientWith = (row: any) => ({
  query: jest.fn<any>(async (sql: string) => {
    if (/FROM users/.test(sql)) return { rows: row ? [row] : [] };
    if (/UPDATE approval_codes SET used_at/.test(sql)) return { rowCount: 1, rows: [{ id: 'code-1' }] };
    return { rows: [], rowCount: 0 };
  }),
}) as any;
const openCodes = (codes: Array<{ id: string; code_hash: string }>) =>
  mockAutocommit.mockImplementation((async (sql: unknown) => {
    if (/UPDATE approval_codes SET attempts = attempts \+ 1/.test(String(sql))) return { rows: codes, rowCount: codes.length };
    return { rows: [], rowCount: 0 };
  }) as never);

describe('approver password is not accepted (approval code only)', () => {
  beforeEach(() => openCodes([]));
  afterEach(() => { delete process.env.APPROVAL_PASSWORDS; });

  it('the approver\'s correct password is refused', async () => {
    await expect(verifySecondApprover(clientWith(approver()), cityReq(), '03001234567', 'Approver123'))
      .rejects.toMatchObject({ http: 400, message: expect.stringContaining('approval code') });
  });

  it('a valid approval code is accepted', async () => {
    openCodes([{ id: 'code-1', code_hash: bcrypt.hashSync('482913', 4) }]);
    await expect(verifySecondApprover(clientWith(approver()), cityReq(), '03001234567', '482913')).resolves.toBe('approver-1');
  });

  it('APPROVAL_PASSWORDS=on (emergency switch) lets the password through again', async () => {
    process.env.APPROVAL_PASSWORDS = 'on';
    await expect(verifySecondApprover(clientWith(approver()), cityReq(), '03001234567', 'Approver123')).resolves.toBe('approver-1');
  });
});

describe('S3: an approval-code try is counted before the code is compared', () => {
  it('reserves the try with one atomic "attempts < max" UPDATE outside the transaction', async () => {
    openCodes([]);
    await expect(verifySecondApprover(clientWith(approver()), cityReq(), '03001234567', '111111')).rejects.toMatchObject({ http: 400 });
    const sql = String(mockAutocommit.mock.calls[0][0]);
    expect(sql).toMatch(/SET attempts = attempts \+ 1/);
    expect(sql).toMatch(/attempts < \$2/);
    expect(mockAutocommit.mock.calls[0][1]).toEqual(['approver-1', 5]);
  });

  it('no try left (the UPDATE matched nothing) → refused even with the right code', async () => {
    openCodes([]); // every open code already at 5 tries
    const client = clientWith(approver());
    await expect(verifySecondApprover(client, cityReq(), '03001234567', '482913')).rejects.toMatchObject({ http: 400 });
    expect(client.query.mock.calls.some((c: any[]) => /SET used_at/.test(String(c[0])))).toBe(false);
  });

  it('a malformed code never touches the counter', async () => {
    openCodes([]);
    await expect(verifySecondApprover(clientWith(approver()), cityReq(), '03001234567', 'abc')).rejects.toMatchObject({ http: 400 });
    expect(mockAutocommit).not.toHaveBeenCalled();
  });
});

describe('S2: who may approve (same rules as the approvals page)', () => {
  const code = () => openCodes([{ id: 'code-1', code_hash: bcrypt.hashSync('482913', 4) }]);

  it('refuses an admin without the approvals.decide permission — and does not use up the code', async () => {
    code();
    await expect(verifySecondApprover(clientWith(approver({ can_decide: false })), cityReq(), '03001234567', '482913'))
      .rejects.toMatchObject({ http: 400, message: expect.stringContaining('not allowed to approve') });
    expect(mockAutocommit).not.toHaveBeenCalled();
  });

  it('refuses an admin of another city — and does not use up the code', async () => {
    code();
    await expect(verifySecondApprover(clientWith(approver({ city_id: OTHER_CITY })), cityReq(), '03001234567', '482913'))
      .rejects.toMatchObject({ http: 400, message: expect.stringContaining('another city') });
    expect(mockAutocommit).not.toHaveBeenCalled();
  });

  it('refuses a city admin whose role has no city when the entry has one', async () => {
    code();
    await expect(verifySecondApprover(clientWith(approver({ city_id: null })), cityReq(), '03001234567', '482913'))
      .rejects.toMatchObject({ http: 400, message: expect.stringContaining('another city') });
  });

  it('a super admin may always approve, whatever city the entry is in', async () => {
    code();
    await expect(verifySecondApprover(clientWith(approver({ role: 'super_admin', can_decide: false, city_id: null })), cityReq(), '03001234567', '482913'))
      .resolves.toBe('approver-1');
  });

  it('with no city on the entry (super admin on "All cities"), any admin holding approvals.decide may approve', async () => {
    code();
    const allCities = fakeReq({ cityScope: { cityId: null, cityName: null, unrestricted: true, dbReady: true } });
    await expect(verifySecondApprover(clientWith(approver({ city_id: OTHER_CITY })), allCities, '03001234567', '482913'))
      .resolves.toBe('approver-1');
  });

  it('the approver query only finds admins with an ACTIVE admins row and reads permission + city', async () => {
    code();
    const client = clientWith(approver());
    await verifySecondApprover(client, cityReq(), '03001234567', '482913');
    const sql = String(client.query.mock.calls[0][0]);
    expect(sql).toMatch(/JOIN admins a ON a\.user_id = u\.id AND a\.is_active IS TRUE/);
    expect(sql).toContain("p.code = 'approvals.decide'");
    expect(sql).toMatch(/AS city_id/);
  });
});
