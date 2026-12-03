import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitHubSourceControlProvider } from "../../src/source-control/providers/github-provider";
import { cleanD1Tables } from "./cleanup";
import { serviceFetch } from "./helpers";

const BASE = "https://test.local";
const BOT_ACTOR = "github:1001";
const REPO_ID = 12345;

const REVIEW_CONTEXT = {
  source: "github_review",
  repositoryId: REPO_ID,
  repoOwner: "acme",
  repoName: "web-app",
  headSha: "a".repeat(40),
};

/** Claims the next review generation of PR #42, as the fork's github-bot does before a review. */
async function claimGeneration(): Promise<number> {
  const res = await serviceFetch(`${BASE}/internal/github-reviews/claim`, {
    method: "POST",
    service: "github-bot",
    body: JSON.stringify({ repoId: REPO_ID, prNumber: 42 }),
  });
  expect(res.status).toBe(200);
  return (await res.json<{ generation: number }>()).generation;
}

async function createSession(githubReview: boolean): Promise<string> {
  const generation = githubReview ? await claimGeneration() : 0;
  vi.spyOn(GitHubSourceControlProvider.prototype, "checkRepositoryAccess").mockResolvedValue({
    repoId: REPO_ID,
    repoOwner: "acme",
    repoName: "web-app",
    defaultBranch: "main",
  });
  const created = await serviceFetch(`${BASE}/sessions`, {
    service: "github-bot",
    method: "POST",
    actor: BOT_ACTOR,
    body: JSON.stringify({
      title: "GitHub: PR #42",
      model: "anthropic/claude-haiku-4-5",
      repoOwner: "acme",
      repoName: "web-app",
      // The fork's session create takes the review's fence, not a flag.
      ...(githubReview
        ? {
            githubReview: { repoId: REPO_ID, prNumber: 42, generation, headSha: "a".repeat(40) },
          }
        : {}),
    }),
  });
  expect(created.status).toBe(201);
  return (await created.json<{ sessionId: string }>()).sessionId;
}

function botPrompt(sessionId: string, callbackContext: unknown) {
  return serviceFetch(`${BASE}/sessions/${sessionId}/prompt`, {
    service: "github-bot",
    method: "POST",
    actor: BOT_ACTOR,
    body: JSON.stringify({ content: "review the pull request", source: "github", callbackContext }),
  });
}

describe("github-bot review status callback context", () => {
  beforeEach(() => cleanD1Tables());
  afterEach(() => vi.restoreAllMocks());

  it("accepts the context for the review session's own repository", async () => {
    const sessionId = await createSession(true);

    const response = await botPrompt(sessionId, REVIEW_CONTEXT);

    expect(response.status).toBe(200);
  });

  it("refuses a context naming another repository", async () => {
    const sessionId = await createSession(true);

    const otherName = await botPrompt(sessionId, { ...REVIEW_CONTEXT, repoName: "other" });
    const otherId = await botPrompt(sessionId, { ...REVIEW_CONTEXT, repositoryId: REPO_ID + 1 });

    expect(otherName.status).toBe(403);
    expect(otherId.status).toBe(403);
  });

  it("refuses a context on a session that does not submit a review", async () => {
    const sessionId = await createSession(false);

    const response = await botPrompt(sessionId, REVIEW_CONTEXT);

    expect(response.status).toBe(403);
  });

  it("still accepts the fork review flow's close-out context from the github-bot", async () => {
    const sessionId = await createSession(true);

    const response = await botPrompt(sessionId, {
      source: "github",
      owner: "acme",
      repo: "web-app",
      prNumber: 42,
      headSha: "a".repeat(40),
    });

    expect(response.status).toBe(200);
  });

  it("refuses any other callback context from the github-bot", async () => {
    const sessionId = await createSession(true);

    const response = await botPrompt(sessionId, { source: "slack", channel: "C1", threadTs: "1" });

    expect(response.status).toBe(400);
  });
});
