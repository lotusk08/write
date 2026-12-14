import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {} }));

const commitFiles = vi.fn();
const readTextFile = vi.fn();
const readTexts = vi.fn();
vi.mock("../shared/github.ts", async (load) => ({
  ...(await load<typeof import("../shared/github.ts")>()),
  commitFiles: (...args: unknown[]) => commitFiles(...args),
  readTextFile: (...args: unknown[]) => readTextFile(...args),
  readTexts: (...args: unknown[]) => readTexts(...args),
}));

const { default: worker } = await import("./index.ts");

const env = { GITHUB_TOKEN: "t", WRITE_PASSWORD: "pw", BLOG_REPO: "o/r", BLOG_BRANCH: "blog", MCP_TOKEN: "secret-token" } as never;
const POST = "---\ntitle: \"Hello\"\ndate: 2026-12-14 10:00:00 +0700\n---\nBody\n";

let id = 0;
async function rpc(method: string, params?: unknown, token = "secret-token", target = env) {
  const response = await worker.fetch(
    new Request("https://write.test/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
    }),
    target,
  );
  return { status: response.status, body: response.status === 200 ? ((await response.json()) as { result?: Record<string, unknown>; error?: unknown }) : null };
}

async function tool(name: string, args: Record<string, unknown>) {
  const { body } = await rpc("tools/call", { name, arguments: args });
  const result = body?.result as { isError?: boolean; content: { text: string }[] };
  return { error: Boolean(result.isError), text: result.content[0].text };
}

afterEach(() => {
  commitFiles.mockReset();
  readTextFile.mockReset();
  readTexts.mockReset();
});

describe("mcp", () => {
  it("is off without MCP_TOKEN and refuses a wrong token", async () => {
    expect((await rpc("ping", undefined, "secret-token", { ...(env as object), MCP_TOKEN: "" } as never)).status).toBe(404);
    expect((await rpc("ping", undefined, "wrong")).status).toBe(401);
  });

  it("initializes and lists the tools", async () => {
    const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
    expect(init.body?.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "write" } });
    const list = await rpc("tools/list");
    const names = (list.body?.result?.tools as { name: string }[]).map((t) => t.name);
    expect(names).toEqual(["list_posts", "read_post", "list_tags", "save_draft", "publish_post"]);
  });

  it("answers a notification with 202 and refuses GET", async () => {
    const note = await worker.fetch(
      new Request("https://write.test/mcp", {
        method: "POST",
        headers: { authorization: "Bearer secret-token" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      }),
      env,
    );
    expect(note.status).toBe(202);
    const get = await worker.fetch(new Request("https://write.test/mcp", { headers: { authorization: "Bearer secret-token" } }), env);
    expect(get.status).toBe(405);
  });

  it("reads only Markdown in the posts and drafts folders", async () => {
    expect((await tool("read_post", { path: "wrangler.jsonc" })).error).toBe(true);
    expect((await tool("read_post", { path: "src/posts/../secret.md" })).error).toBe(true);
    readTextFile.mockResolvedValue({ markdown: POST, sha: "a".repeat(40) });
    const read = await tool("read_post", { path: "src/posts/2026-12-01-hello.md" });
    expect(JSON.parse(read.text)).toMatchObject({ sha: "a".repeat(40), markdown: POST });
  });

  it("lists posts and drafts", async () => {
    readTexts.mockResolvedValue([
      { path: "src/posts/2026-12-01-hello.md", text: POST },
      { path: "src/drafts/2026-12-14-next.md", text: POST.replace("Hello", "Next") },
    ]);
    const listed = JSON.parse((await tool("list_posts", {})).text);
    expect(listed.posts).toEqual([expect.objectContaining({ path: "src/posts/2026-12-01-hello.md", title: "Hello" })]);
    expect(listed.drafts[0].title).toBe("Next");
  });

  it("saves drafts only in the drafts folder, never over a newer version", async () => {
    expect((await tool("save_draft", { path: "src/posts/2026-12-14-x.md", markdown: POST, sha: "" })).error).toBe(true);
    expect((await tool("save_draft", { path: "src/drafts/x.md", markdown: POST, sha: "" })).error).toBe(true);
    expect((await tool("save_draft", { path: "src/drafts/2026-12-14-x.md", markdown: "no front matter", sha: "" })).error).toBe(true);
    commitFiles.mockResolvedValue({ shas: { "src/drafts/2026-12-14-x.md": "b".repeat(40) }, commitUrl: "https://github.com/o/r/commit/1" });
    const saved = await tool("save_draft", { path: "src/drafts/2026-12-14-x.md", markdown: POST, sha: "" });
    expect(saved.error).toBe(false);
    expect(commitFiles).toHaveBeenCalledWith(
      expect.objectContaining({ repo: "o/r", branch: "blog", expect: [{ path: "src/drafts/2026-12-14-x.md", sha: "" }], remove: [] }),
    );
  });

  it("publishes a draft as a post and removes the draft in one commit", async () => {
    commitFiles.mockResolvedValue({ shas: { "src/posts/2026-12-14-x.md": "c".repeat(40) }, commitUrl: "u" });
    const draft = { path: "src/drafts/2026-12-14-x.md", sha: "d".repeat(40) };
    const done = await tool("publish_post", { path: "src/posts/2026-12-14-x.md", markdown: POST, sha: "", draft_path: draft.path, draft_sha: draft.sha });
    expect(done.error).toBe(false);
    expect(commitFiles).toHaveBeenCalledWith(
      expect.objectContaining({ expect: [{ path: "src/posts/2026-12-14-x.md", sha: "" }, draft], remove: [draft.path] }),
    );
  });
});
