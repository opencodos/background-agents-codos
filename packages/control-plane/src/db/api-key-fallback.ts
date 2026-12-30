import type { ModelProviderId } from "@open-inspect/shared/model-providers";
import { z } from "zod";
import type { SqlDatabase } from "./sql-database";
import { MS_PER_DAY } from "./utc-day";

const limitRowSchema = z.object({ daily_limit_usd: z.number().positive() });
const spentRowSchema = z.object({ spent: z.number().nullable() });

/**
 * Whether sessions on a connected account may carry on with the provider's API key at the
 * account's usage limit, and how much of that a UTC day allows. Off until a limit is set.
 */
export class ApiKeyFallbackStore {
  constructor(private readonly db: SqlDatabase) {}

  /** The daily limit in USD, or null when the fallback is off. */
  async getDailyLimit(provider: ModelProviderId): Promise<number | null> {
    const row = await this.db
      .prepare("SELECT daily_limit_usd FROM model_provider_api_key_fallbacks WHERE provider = ?")
      .bind(provider)
      .first<unknown>();
    return row ? limitRowSchema.parse(row).daily_limit_usd : null;
  }

  async setDailyLimit(
    provider: ModelProviderId,
    dailyLimitUsd: number | null,
    actorId: string | null,
    now = Date.now()
  ): Promise<void> {
    if (dailyLimitUsd === null) {
      await this.db
        .prepare("DELETE FROM model_provider_api_key_fallbacks WHERE provider = ?")
        .bind(provider)
        .run();
      return;
    }
    await this.db
      .prepare(
        `INSERT INTO model_provider_api_key_fallbacks
           (provider, daily_limit_usd, updated_by, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (provider) DO UPDATE SET
           daily_limit_usd = excluded.daily_limit_usd,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`
      )
      .bind(provider, dailyLimitUsd, actorId, now)
      .run();
  }

  /**
   * What every session's fallback cost on the current UTC day. OpenAI is the only provider with a
   * fallback, so the sum needs no provider column.
   */
  async getSpentToday(now = Date.now()): Promise<number> {
    const row = await this.db
      .prepare(
        "SELECT SUM(api_key_fallback_cost_usd) AS spent FROM session_usage_daily WHERE day_index = ?"
      )
      .bind(Math.floor(now / MS_PER_DAY))
      .first<unknown>();
    return spentRowSchema.parse(row).spent ?? 0;
  }
}
