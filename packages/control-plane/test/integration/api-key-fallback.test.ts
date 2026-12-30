import { beforeEach, describe, expect, it, vi } from "vitest";
import { createExecutionContext, env } from "cloudflare:test";
import { createProviderApiKey } from "../../src/db/provider-api-keys";
import { ProviderDefaultStore } from "../../src/db/provider-account-defaults";
import { MS_PER_DAY } from "../../src/db/utc-day";
import { cleanD1Tables } from "./cleanup";
import {
  initNamedSession,
  queryDO,
  routeRequest,
  seedMessage,
  seedSandboxAuth,
  serviceFetch,
  sqlDatabase,
} from "./helpers";

const ACCOUNT_ID = "b".repeat(32);
const SETTINGS = "https://test.local/model-provider-account-defaults/openai/api-key-fallback";
const RESETS_AT = Date.UTC(2030, 0, 2, 10, 48);

let counter = 0;

async function seedOpenAI({ key = true }: { key?: boolean } = {}) {
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO model_provider_accounts
      (id, provider, display_name, external_account_id, status, created_at, updated_at)
      VALUES (?, 'openai', 'Team ChatGPT', 'acct-1', 'active', ?, ?)`
  )
    .bind(ACCOUNT_ID, now, now)
    .run();
  await new ProviderDefaultStore(sqlDatabase(env.DB)).set("openai", ACCOUNT_ID, null, now);
  if (key) {
    await createProviderApiKey(
      sqlDatabase(env.DB),
      env,
      "openai",
      { OPENAI_API_KEY: "sk-fallback-secret" },
      { userId: null }
    );
  }
}

async function openAISession(authMode: "provider_account" | "api_key" = "provider_account") {
  const name = `api-key-fallback-${Date.now()}-${counter++}`;
  const { stub } = await initNamedSession(name, {
    providerAuth:
      authMode === "provider_account"
        ? [
            {
              provider: "openai",
              authMode,
              providerAccountId: ACCOUNT_ID,
              selectionSource: "explicit",
            },
          ]
        : [],
  });
  await seedSandboxAuth(stub, { authToken: "sandbox-token", sandboxId: "sandbox-1" });
  const ask = (body: unknown, provider = "openai") =>
    routeRequest(
      new Request(`http://localhost/sessions/${name}/provider-auth/${provider}/api-key-fallback`, {
        method: "POST",
        headers: { Authorization: "Bearer sandbox-token", "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      env,
      createExecutionContext()
    );
  const step = (messageCostUsd: number, stepId: string) =>
    stub.fetch("http://internal/internal/sandbox-event", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "step_finish",
        messageId: "turn-1",
        stepId,
        messageCostUsd,
        sandboxId: "sandbox-1",
        timestamp: Date.now() / 1000,
      }),
    });
  const notes = async () =>
    (
      await queryDO<{ data: string }>(
        stub,
        "SELECT data FROM events WHERE type = 'warning' ORDER BY created_at, rowid"
      )
    ).map((row) => (JSON.parse(row.data) as { message: string }).message);
  return { name, stub, ask, step, notes };
}

const setLimit = (dailyLimitUsd: number | null) =>
  serviceFetch(SETTINGS, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dailyLimitUsd }),
  });

describe("API key fallback", () => {
  beforeEach(async () => {
    await cleanD1Tables();
    await env.DB.exec(
      "DELETE FROM model_provider_api_key_fallbacks; DELETE FROM session_usage_daily; DELETE FROM model_provider_account_defaults WHERE provider = 'openai'; DELETE FROM model_provider_account_credentials WHERE provider_account_id IN (SELECT id FROM model_provider_accounts WHERE provider = 'openai'); DELETE FROM model_provider_accounts WHERE provider = 'openai';"
    );
  });

  it("is off until a daily limit is set, and then hands out nothing", async () => {
    await seedOpenAI();
    const session = await openAISession();

    expect(await (await serviceFetch(SETTINGS)).json()).toEqual({
      dailyLimitUsd: null,
      spentTodayUsd: 0,
    });
    const response = await session.ask({ use: "api_key", resetsAt: RESETS_AT });
    expect(await response.json()).toEqual({ granted: false, message: null });
    expect(await session.notes()).toEqual([]);
  });

  it("needs a stored API key and a positive limit to be turned on", async () => {
    await seedOpenAI({ key: false });
    expect((await setLimit(10)).status).toBe(409);
    expect((await setLimit(0)).status).toBe(400);
    expect((await setLimit(null)).status).toBe(200);
  });

  it("grants the key, says so once, books its cost, and returns to the account", async () => {
    await seedOpenAI();
    expect((await setLimit(5)).status).toBe(200);
    const session = await openAISession();
    const [{ id: authorId }] = await queryDO<{ id: string }>(
      session.stub,
      "SELECT id FROM participants LIMIT 1"
    );
    await seedMessage(session.stub, {
      id: "turn-1",
      authorId,
      content: "Build it",
      source: "web",
      status: "processing",
      createdAt: Date.now(),
      startedAt: Date.now(),
    });
    await session.step(1, "on-account");

    const granted = await session.ask({ use: "api_key", resetsAt: RESETS_AT });
    expect(granted.headers.get("Cache-Control")).toContain("no-store");
    expect(await granted.json()).toEqual({ granted: true, apiKey: "sk-fallback-secret" });
    expect((await session.ask({ use: "api_key", resetsAt: RESETS_AT })).status).toBe(200);
    expect(await session.notes()).toEqual([
      "ChatGPT usage limit reached. This run continues on the OpenAI API key, billed at API prices, until the limit resets (2030-01-02 10:48 UTC).",
    ]);

    await session.step(3.5, "on-key");
    // The daily limit is checked while the turn runs, so its cost cannot wait for the turn to end.
    await vi.waitFor(async () => {
      expect(await (await serviceFetch(SETTINGS)).json()).toEqual({
        dailyLimitUsd: 5,
        spentTodayUsd: 2.5,
      });
    });

    expect((await session.ask({ use: "subscription" })).status).toBe(200);
    await session.step(4, "back-on-account");
    expect((await session.notes()).at(-1)).toBe("This run is back on the ChatGPT account.");
    expect(
      await queryDO(
        session.stub,
        "SELECT cost_usd, api_key_fallback_cost_usd FROM session_cost_daily"
      )
    ).toEqual([{ cost_usd: 4, api_key_fallback_cost_usd: 2.5 }]);
  });

  it("refuses once today's limit is used up, whichever session used it", async () => {
    await seedOpenAI();
    await setLimit(5);
    const other = await openAISession();
    const today = Math.floor(Date.now() / MS_PER_DAY);
    const insert = env.DB.prepare(
      `INSERT INTO session_usage_daily (session_id, day_index, cost_usd, api_key_fallback_cost_usd)
       VALUES (?, ?, 9, ?)`
    );
    await env.DB.batch([insert.bind(other.name, today, 5), insert.bind(other.name, today - 1, 9)]);
    const session = await openAISession();

    const refused = await (await session.ask({ use: "api_key" })).json<{ message: string }>();
    expect(refused).toMatchObject({ granted: false });
    expect(refused.message).toContain("today's $5.00");
    expect(await session.notes()).toEqual([]);

    await setLimit(6);
    expect(await (await session.ask({ use: "api_key" })).json()).toMatchObject({ granted: true });
  });

  it("refuses sessions that do not run on a connected account", async () => {
    await seedOpenAI();
    await setLimit(5);
    const session = await openAISession("api_key");
    const response = await session.ask({ use: "api_key" });
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain("sk-fallback-secret");
  });

  it("refuses other providers and people without permission", async () => {
    await seedOpenAI();
    const session = await openAISession();
    expect((await session.ask({ use: "api_key" }, "xai")).status).toBe(400);
    const viewer = await serviceFetch(SETTINGS, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dailyLimitUsd: 5 }),
      as: { userId: "66666666666666666666666666666666", role: "viewer" },
    });
    expect(viewer.status).toBe(403);
  });
});
