-- ============================================================================
-- Migration 83 — Info, blog posts and offers written by the office
-- (owner's list of 25 Dec 2026, points 3 and 4).
--
-- 1. `articles`: one row per post. `kind` is 'info', 'blog' or 'offer'; an
--    offer may end on a date (Pakistan time), after which it leaves the lists.
--    city_id NULL = shown in every city (super admin only); a city id = that
--    city's own post (its city admin, or the super admin).
--    `body` is PLAIN TEXT with light markup (headings, lists, bold, links,
--    pictures) — never HTML. The website and the app build it from text.
-- 2. The home-screen widget of the customer app is now set per city, and can
--    point at one of these posts. It stays in site_settings (keys app_widget_*,
--    city rows since migration 06/20) — no table change is needed for it.
-- 3. Permissions content.view / content.manage. Given to every role that can
--    already change the shop front (banner or settings), so a city admin can
--    use it at once; the owner can tick it for others under Admin Roles.
--
-- Only adds. Safe to run again.
-- ============================================================================

CREATE TABLE IF NOT EXISTS articles (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  city_id       UUID REFERENCES service_cities(id) ON DELETE CASCADE,
  kind          VARCHAR(10)  NOT NULL DEFAULT 'info' CHECK (kind IN ('info', 'blog', 'offer')),
  language      VARCHAR(2)   NOT NULL DEFAULT 'ur' CHECK (language IN ('ur', 'en')),
  slug          VARCHAR(120) NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title         VARCHAR(160) NOT NULL CHECK (btrim(title) <> ''),
  summary       VARCHAR(300) NOT NULL DEFAULT '',
  body          TEXT         NOT NULL DEFAULT '',
  cover_url     TEXT,
  status        VARCHAR(10)  NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  published_at  TIMESTAMPTZ,
  offer_ends_on DATE,
  created_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT articles_published_has_date CHECK (status <> 'published' OR published_at IS NOT NULL),
  CONSTRAINT articles_only_offers_end CHECK (offer_ends_on IS NULL OR kind = 'offer')
);

CREATE INDEX IF NOT EXISTS idx_articles_public
  ON articles (published_at DESC) WHERE status = 'published';
CREATE INDEX IF NOT EXISTS idx_articles_city ON articles (city_id, updated_at DESC);

-- RLS like every other table (migration 76 also installs a trigger for this,
-- but Supabase may refuse event triggers). The backend, as owner, is unaffected.
ALTER TABLE articles ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE articles IS 'Info pages, blog posts and offers for the website and the customer app. Body is plain text, never HTML.';

INSERT INTO permissions (code, description, category) VALUES
  ('content.view',   'View info, blog posts and offers',            'Content'),
  ('content.manage', 'Write / publish info, blog posts and offers, and choose what the app widget shows', 'Content')
ON CONFLICT (code) DO NOTHING;

INSERT INTO admin_role_permissions (role_id, permission_id)
SELECT DISTINCT have.role_id, give.id
  FROM admin_role_permissions have
  JOIN permissions p ON p.id = have.permission_id
                    AND p.code IN ('settings.banner.update', 'settings.update')
  CROSS JOIN permissions give
 WHERE give.code IN ('content.view', 'content.manage')
ON CONFLICT DO NOTHING;
