import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GiteaProvider } from "../../src/providers/gitea";
import { checkHumanActor } from "../../src/github/validation/actor";
import { getUntrustedPrDisallowedTools } from "../../src/github/validation/untrusted-pr";
import { createMockAutomationContext, createMockContext } from "../mockContext";

const originalFetch = globalThis.fetch;
const originalApiUrl = process.env.GITEA_API_URL;
const originalServerUrl = process.env.GITEA_SERVER_URL;
let requests: string[];

function mockApi(permissions: Record<string, string>) {
  requests = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    requests.push(url);
    const user = url.match(/collaborators\/([^/]+)\/permission$/)?.[1];
    return Response.json(
      user ? { permission: permissions[user] ?? "read" } : { login: "alice" },
    );
  }) as typeof fetch;
}

function restore(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

describe("GiteaProvider", () => {
  beforeEach(() => {
    process.env.GITEA_SERVER_URL = "https://gitea.example.com";
    process.env.GITEA_API_URL = "https://gitea.example.com/api/v1";
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    restore("GITEA_API_URL", originalApiUrl);
    restore("GITEA_SERVER_URL", originalServerUrl);
  });

  const prBy = (login: string) =>
    createMockContext({
      isPR: true,
      payload: { pull_request: { user: { login } } } as any,
    });

  test("shared checks trust a repository owner and ask the Gitea server", async () => {
    mockApi({ alice: "owner" });
    const client = new GiteaProvider().createRestClient("token");
    expect(await getUntrustedPrDisallowedTools(client, prBy("alice"))).toEqual(
      [],
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]).toStartWith("https://gitea.example.com/api/v1/repos/");
  });

  test("shared checks restrict an author without write access", async () => {
    mockApi({});
    const client = new GiteaProvider().createRestClient("token");
    expect(
      await getUntrustedPrDisallowedTools(client, prBy("mallory")),
    ).not.toEqual([]);
  });

  test("a Gitea user, which has no account type, counts as human", async () => {
    mockApi({});
    const client = new GiteaProvider().createRestClient("token");
    await checkHumanActor(client, createMockContext({ actor: "alice" }));
  });

  test("workflow_run also checks who started the upstream run", async () => {
    mockApi({ alice: "write" });
    const base = createMockAutomationContext({
      eventName: "workflow_run",
      actor: "alice",
    });
    const run = (login: string) => ({
      ...base,
      payload: {
        workflow_run: {
          actor: { login },
          head_repository: { full_name: base.repository.full_name },
        },
      } as any,
    });
    const provider = new GiteaProvider();
    expect(await provider.checkWritePermissions("token", run("alice"))).toBe(
      true,
    );
    expect(await provider.checkWritePermissions("token", run("mallory"))).toBe(
      false,
    );
  });
});
