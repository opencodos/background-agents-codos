import type { SessionCoreRepository } from "./session-core-repository";

export type ApiKeyFallbackUse =
  { use: "api_key"; resetsAt: number | null } | { use: "subscription" };

/**
 * Which login this session's model requests run on while its connected account is at the usage
 * limit. The sandbox reports each switch; cost that arrives while the API key serves is booked as
 * fallback cost, and the timeline says which login took over.
 */
export class ApiKeyFallbackService {
  constructor(
    private readonly repository: Pick<
      SessionCoreRepository,
      "isApiKeyFallbackActive" | "setApiKeyFallbackActive"
    >,
    private readonly note: (message: string) => void
  ) {}

  /** Reports repeat (one per request on the key), so only a change is recorded. */
  record(report: ApiKeyFallbackUse): void {
    const active = report.use === "api_key";
    if (this.repository.isApiKeyFallbackActive() === active) return;
    this.repository.setApiKeyFallbackActive(active);
    this.note(
      report.use === "api_key"
        ? `ChatGPT usage limit reached. This run continues on the OpenAI API key, billed at API prices, ${
            report.resetsAt === null
              ? "until the ChatGPT account is available again."
              : `until the limit resets (${formatReset(report.resetsAt)}).`
          }`
        : "This run is back on the ChatGPT account."
    );
  }
}

function formatReset(resetsAt: number): string {
  return `${new Date(resetsAt).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}
