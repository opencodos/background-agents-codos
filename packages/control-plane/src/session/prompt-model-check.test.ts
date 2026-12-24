import { describe, expect, it, vi } from "vitest";
import { isValidModel, TEST_MODELS } from "@open-inspect/shared/models";
import type { SqlDatabase } from "../db/sql-database";
import {
  MODEL_MIN_RUNTIME_GENERATION,
  SANDBOX_RUNTIME_GENERATION,
  SANDBOX_RUNTIME_VERSION,
} from "../sandbox/runtime-manifest";
import {
  createPromptModelCheck,
  promptModelRefusal,
  type PromptModelCheckDeps,
} from "./prompt-model-check";

function check(overrides: Partial<PromptModelCheckDeps> = {}) {
  const deps: PromptModelCheckDeps = {
    // Legacy harnesses never read the database here.
    db: {} as SqlDatabase,
    getHarness: () => "opencode",
    readProviderConnections: vi.fn(async () => [
      { id: "noop" as const, apiKey: true, subscription: false },
    ]),
    providerAuthenticationError: vi.fn(async () => null),
    getReadyRuntimeVersion: () => null,
    log: { warn: vi.fn() },
    ...overrides,
  };
  return { deps, run: createPromptModelCheck(deps) };
}

describe("createPromptModelCheck", () => {
  it("passes a connected model and then asks for provider auth", async () => {
    const { deps, run } = check();
    await expect(run(TEST_MODELS.default)).resolves.toBeNull();
    expect(deps.providerAuthenticationError).toHaveBeenCalledWith(TEST_MODELS.default);
  });

  it("refuses a model whose provider is not connected with provider_not_connected", async () => {
    const { deps, run } = check();
    await expect(run("anthropic/claude-sonnet-4-6")).resolves.toEqual({
      code: "provider_not_connected",
      message: expect.stringContaining("Model Providers"),
      provider: "anthropic",
    });
    expect(deps.providerAuthenticationError).not.toHaveBeenCalled();
  });

  it("uses the harness to decide what counts as connected", async () => {
    const readProviderConnections = async () => [
      { id: "anthropic" as const, apiKey: false, subscription: true },
    ];
    await expect(
      check({ readProviderConnections }).run("anthropic/claude-sonnet-4-6")
    ).resolves.toMatchObject({
      code: "provider_not_connected",
      message: expect.stringContaining("API key"),
    });
    await expect(
      check({ readProviderConnections, getHarness: () => "claude" }).run(
        "anthropic/claude-sonnet-4-6"
      )
    ).resolves.toBeNull();
  });

  it("reports a provider authentication error as HARNESS_MODEL_INCOMPATIBLE", async () => {
    const { run } = check({
      providerAuthenticationError: async () => "No noop authentication is configured",
    });
    await expect(run(TEST_MODELS.default)).resolves.toEqual({
      code: "HARNESS_MODEL_INCOMPATIBLE",
      message: "No noop authentication is configured",
    });
  });

  describe("sandbox runtime floor", () => {
    const readProviderConnections = async () => [
      { id: "anthropic" as const, apiKey: true, subscription: false },
    ];

    it.each(["claude", "opencode"] as const)(
      "refuses a model the ready %s sandbox is too old for",
      async (harness) => {
        const { run } = check({
          readProviderConnections,
          getHarness: () => harness,
          getReadyRuntimeVersion: () => "v84-opencode-2-5-1",
        });
        for (const model of ["anthropic/claude-sonnet-5-6", "anthropic/claude-opus-5-6"]) {
          await expect(run(model)).resolves.toEqual({
            code: "HARNESS_MODEL_INCOMPATIBLE",
            message: expect.stringContaining("Start a new session"),
          });
        }
        await expect(run("anthropic/claude-sonnet-5-5")).resolves.toBeNull();
      }
    );

    it.each([SANDBOX_RUNTIME_VERSION, null])("allows the model on runtime %s", async (version) => {
      const { run } = check({ readProviderConnections, getReadyRuntimeVersion: () => version });
      await expect(run("anthropic/claude-sonnet-5-6")).resolves.toBeNull();
    });

    it("names only catalog models and generations that exist", () => {
      for (const [model, generation] of Object.entries(MODEL_MIN_RUNTIME_GENERATION)) {
        expect(isValidModel(model)).toBe(true);
        expect(generation).toBeLessThanOrEqual(SANDBOX_RUNTIME_GENERATION);
      }
    });
  });

  it("treats an unreadable connection status as unknown instead of throwing", async () => {
    const { deps, run } = check({
      readProviderConnections: async () => {
        throw new Error("d1 unavailable");
      },
    });
    await expect(run("anthropic/claude-sonnet-4-6")).resolves.toBeNull();
    expect(deps.log.warn).toHaveBeenCalledWith(
      "provider_connections.unavailable",
      expect.objectContaining({ error: "d1 unavailable" })
    );
    expect(deps.providerAuthenticationError).toHaveBeenCalled();
  });
});

describe("promptModelRefusal", () => {
  it("keeps a disconnected provider distinguishable", () => {
    expect(
      promptModelRefusal({
        code: "provider_not_connected",
        message: "Anthropic is not connected.",
        provider: "anthropic",
      })
    ).toEqual({
      code: "provider_not_connected",
      message: "Anthropic is not connected.",
      provider: "anthropic",
    });
  });

  it.each(["model", "provider_auth", "reasoning_effort"] as const)(
    "reports a %s incompatibility as HARNESS_MODEL_INCOMPATIBLE",
    (code) => {
      expect(promptModelRefusal({ code, message: "Cannot run." })).toEqual({
        code: "HARNESS_MODEL_INCOMPATIBLE",
        message: "Cannot run.",
      });
    }
  );
});
