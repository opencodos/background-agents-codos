import type { ApiKeyFallbackRepository } from "./api-key-fallback-repository";

export type ApiKeyFallbackSwitch =
  { to: "api_key"; sandboxId: string; resetsAt: number | null } | { to: "account" };

/**
 * Says in the session's timeline which login its model requests run on while the connected account
 * is at its usage limit. Only the display depends on this: what the key costs is booked per
 * request, in `ApiKeyFallbackStore`.
 */
export class ApiKeyFallbackService {
  constructor(
    private readonly repository: Pick<ApiKeyFallbackRepository, "getSandboxId" | "setSandboxId">,
    private readonly note: (message: string) => void
  ) {}

  /** Reports repeat (one per request on the key), so only a switch is noted. */
  record(report: ApiKeyFallbackSwitch): void {
    const previous = this.repository.getSandboxId();
    if (report.to === "account") {
      if (previous === null) return;
      this.repository.setSandboxId(null);
      this.note("This run is back on the ChatGPT account.");
      return;
    }
    // A replaced sandbox can't report that it went back to the account, so its switch is over.
    if (previous === report.sandboxId) return;
    this.repository.setSandboxId(report.sandboxId);
    this.note(
      `ChatGPT usage limit reached. This run continues on the OpenAI API key, billed at API prices, ${
        report.resetsAt === null
          ? "until the ChatGPT account is available again."
          : `until the limit resets (${formatReset(report.resetsAt)}).`
      }`
    );
  }
}

function formatReset(resetsAt: number): string {
  return `${new Date(resetsAt).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}
