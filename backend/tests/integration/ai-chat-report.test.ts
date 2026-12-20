// ============================================================================
// "REPORT" UNDER AN AI ANSWER (store rule for apps with an AI chat) — Dec 2026
// A customer flags a wrong / offensive answer without leaving the app. The
// report is logged (alerts) and stored; it is accepted even when the table is
// not there yet, and it never needs a sign-in.
// ============================================================================

import { jest } from '@jest/globals';
import request from 'supertest';
import { query } from '@/config/database';
import aiChatRoutes from '@/routes/aiChat.routes';
import { buildApp, signAccessToken } from './helpers';

const mockQuery = query as jest.MockedFunction<typeof query>;
const app = buildApp('/api/ai-chat', aiChatRoutes);
const ok = (rows: unknown[] = []): any => ({ rows, rowCount: rows.length, command: 'INSERT', oid: 0, fields: [] });

let inserts: Array<{ text: string; params: unknown[] }>;

beforeEach(() => {
  inserts = [];
  mockQuery.mockImplementation((async (sql: unknown, params?: unknown[]) => {
    const text = String(sql);
    if (text.includes('INSERT INTO ai_chat_reports')) inserts.push({ text, params: params || [] });
    return ok([]);
  }) as never);
});

describe('POST /api/ai-chat/report', () => {
  it('a guest can report an answer; it is stored with the question, reason and platform', async () => {
    const res = await request(app).post('/api/ai-chat/report').send({
      answer: '  Aloo is Rs 5 per kg  ',
      question: 'aloo ka rate?',
      reason: 'Wrong price',
      platform: 'customer-app',
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toEqual({ reported: true });
    expect(inserts).toHaveLength(1);
    expect(inserts[0].params).toEqual(['Aloo is Rs 5 per kg', 'aloo ka rate?', 'Wrong price', 'customer-app', null]);
  });

  it('a signed-in customer is linked to the report', async () => {
    const res = await request(app)
      .post('/api/ai-chat/report')
      .set('Authorization', `Bearer ${signAccessToken({ userId: 'user-7' })}`)
      .send({ answer: 'bad answer' });
    expect(res.status).toBe(201);
    expect(inserts[0].params[4]).toBe('user-7');
  });

  it('needs the answer; overlong text is cut, an unknown platform is dropped', async () => {
    expect((await request(app).post('/api/ai-chat/report').send({ reason: 'x' })).status).toBe(400);
    expect((await request(app).post('/api/ai-chat/report').send({ answer: '   ' })).status).toBe(400);
    expect(inserts).toHaveLength(0);

    await request(app).post('/api/ai-chat/report').send({ answer: 'a'.repeat(9000), reason: 'r'.repeat(900), platform: 'hacker' });
    expect(String(inserts[0].params[0])).toHaveLength(4000);
    expect(String(inserts[0].params[2])).toHaveLength(500);
    expect(inserts[0].params[3]).toBeNull();
  });

  it('is still accepted when the table is not there yet (the report is in the log)', async () => {
    mockQuery.mockImplementation((async (sql: unknown) => {
      if (String(sql).includes('INSERT INTO ai_chat_reports')) throw new Error('relation "ai_chat_reports" does not exist');
      return ok([]);
    }) as never);
    const res = await request(app).post('/api/ai-chat/report').send({ answer: 'bad answer' });
    expect(res.status).toBe(201);
  });
});
