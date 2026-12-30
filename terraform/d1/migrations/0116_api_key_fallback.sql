-- The API key fallback: when a connected account reaches its usage limit, its
-- sessions carry on with the provider's default API key, up to a daily amount.
-- A row turns the fallback on for a provider; no row means it is off.
CREATE TABLE model_provider_api_key_fallbacks (
  provider        TEXT PRIMARY KEY,
  daily_limit_usd REAL NOT NULL CHECK (daily_limit_usd > 0),
  updated_by      TEXT,
  updated_at      INTEGER NOT NULL
);

-- The part of a session's daily cost that ran on the API key as a fallback. The
-- daily amount is checked against its sum. Restated with the session's other
-- daily figures, so earlier days need no backfill.
ALTER TABLE session_usage_daily ADD COLUMN api_key_fallback_cost_usd REAL NOT NULL DEFAULT 0
  CHECK (api_key_fallback_cost_usd >= 0);
