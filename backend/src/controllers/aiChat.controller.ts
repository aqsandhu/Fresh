// ============================================================================
// AI CHAT CONTROLLER — public status + message proxy (key stays server-side)
// ============================================================================

import { Request, Response } from 'express';
import { asyncHandler } from '../middleware';
import { successResponse, errorResponse } from '../utils/response';
import { resolvePublicCityId } from '../utils/cityScope';
import { getAiConfig, aiEnabled, generateReply, type ChatMessage } from '../services/aiChat.service';
import { query } from '../config/database';
import logger from '../utils/logger';

const MAX_HISTORY = 8;
const MAX_LEN = 1000;

/**
 * Whether the assistant is available (public — no key exposed).
 * GET /api/ai-chat/status
 */
/** One history entry as the client sent it: a user / assistant turn with text. */
const isChatEntry = (m: unknown): m is ChatMessage => {
  const e = m as { role?: unknown; content?: unknown } | null;
  return (
    !!e && typeof e === 'object' &&
    (e.role === 'user' || e.role === 'assistant') &&
    typeof e.content === 'string' && e.content.trim() !== ''
  );
};

export const getStatus = asyncHandler(async (_req: Request, res: Response) => {
  const cfg = await getAiConfig();
  successResponse(res, { enabled: aiEnabled(cfg) }, 'AI status');
});

/**
 * Send a message and get a reply.
 * POST /api/ai-chat/message  { messages?: [{role,content}], message?: string }
 */
export const postMessage = asyncHandler(async (req: Request, res: Response) => {
  const cfg = await getAiConfig();
  if (!aiEnabled(cfg)) {
    return errorResponse(res, 'AI assistant is not available right now.', 503);
  }

  // Accept either a single message or a short history.
  const rawHistory: unknown[] = Array.isArray(req.body.messages) ? req.body.messages : [];
  const history: ChatMessage[] = rawHistory
    .filter(isChatEntry)
    .slice(-MAX_HISTORY)
    .map((m) => ({ role: m.role, content: String(m.content).trim().slice(0, MAX_LEN) }));

  const single = typeof req.body.message === 'string' ? req.body.message.trim() : '';
  if (single) history.push({ role: 'user', content: single.slice(0, MAX_LEN) });

  if (history.length === 0 || history[history.length - 1].role !== 'user') {
    return errorResponse(res, 'A user message is required', 400);
  }

  try {
    const cityId = await resolvePublicCityId(req);
    const page = typeof req.body.page === 'string' ? req.body.page.trim().slice(0, 160) : null;
    const reply = await generateReply(history, { cityId, page });
    if (!reply) {
      return errorResponse(res, 'No response generated. Please try again.', 502);
    }
    successResponse(res, { reply }, 'AI reply');
  } catch {
    return errorResponse(res, 'The assistant could not respond right now. Please try again.', 502);
  }
});

const REPORT_MAX_ANSWER = 4000;
const REPORT_MAX_QUESTION = 1000;
const REPORT_MAX_REASON = 500;
const REPORT_PLATFORMS = ['website', 'customer-app'];

/**
 * A customer flags an answer of the assistant as wrong or offensive.
 * POST /api/ai-chat/report  { answer, question?, reason?, platform? }
 *
 * The report is written to the log (so it reaches the error alerts) and kept in
 * ai_chat_reports. It is accepted even when the table is not there yet — the
 * customer must never be told "could not report" because of a missing table.
 */
export const reportAnswer = asyncHandler(async (req: Request, res: Response) => {
  const text = (value: unknown, max: number): string =>
    typeof value === 'string' ? value.trim().slice(0, max) : '';

  const answer = text(req.body?.answer, REPORT_MAX_ANSWER);
  if (!answer) {
    return errorResponse(res, 'The answer being reported is required', 400);
  }
  const question = text(req.body?.question, REPORT_MAX_QUESTION) || null;
  const reason = text(req.body?.reason, REPORT_MAX_REASON) || null;
  const platformRaw = text(req.body?.platform, 20);
  const platform = REPORT_PLATFORMS.includes(platformRaw) ? platformRaw : null;
  const userId = req.user?.userId || null;

  logger.warn('AI assistant answer reported by a customer', {
    platform,
    reason,
    answerStart: answer.slice(0, 200),
    signedIn: Boolean(userId),
  });

  try {
    await query(
      `INSERT INTO ai_chat_reports (answer, question, reason, platform, user_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [answer, question, reason, platform, userId]
    );
  } catch (error) {
    logger.error('Could not store an AI answer report (it is in the log above)', {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  successResponse(res, { reported: true }, 'Thank you — the answer has been reported to our team.', 201);
});
