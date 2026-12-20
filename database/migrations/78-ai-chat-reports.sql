-- 78: a customer can report an answer of the AI assistant from inside the app
-- or the website ("Report" under the answer). The store rules for apps with an
-- AI chat ask for exactly this: a way to flag a wrong or offensive answer to
-- the developer without leaving the app. One row per report; nothing about the
-- reporter is kept except, when signed in, the account. Safe to run again.
CREATE TABLE IF NOT EXISTS ai_chat_reports (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  answer     TEXT        NOT NULL,
  question   TEXT,
  reason     TEXT,
  platform   VARCHAR(20),
  user_id    UUID        REFERENCES users(id) ON DELETE SET NULL,
  status     VARCHAR(20) NOT NULL DEFAULT 'open',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_chat_reports_open ON ai_chat_reports (created_at DESC) WHERE status = 'open';
