import { commitFiles, GitHubError, readTextFile, readTexts } from "../shared/github.ts";
import { bytesToBase64 } from "../shared/base64.ts";
import { frontField, frontMatter } from "../shared/front.ts";
import type { SiteFile } from "../shared/types.ts";
import { bearer, type McpTool, serveMcp, ToolError } from "./mcp-rpc.ts";

export interface McpEnv {
  MCP_TOKEN?: string;
  GITHUB_TOKEN?: string;
  BLOG_REPO?: string;
  BLOG_BRANCH?: string;
  SITE_URL?: string;
  SOURCE_RATE?: RateLimit;
}

export interface McpContext {
  token: string;
  repo: string;
  branch: string;
  postsDir: string;
  draftsDir: string;
  siteUrl: string;
  siteFile: (path: string, text: string) => SiteFile;
  sameSecret: (a: string, b: string) => Promise<boolean>;
}

const MARKDOWN = /\.(md|markdown)$/i;
const SHA = /^[0-9a-f]{40}$/;
const NEW_NAME = /^\d{4}-\d{2}-\d{2}-[^/\s]+\.md$/;
// eslint-disable-next-line no-control-regex -- control characters are what this matches
const UNSAFE_PATH = /[%?#\\\x00-\x1f\x7f]/;
const MAX_MARKDOWN = 1_000_000;

const FORMAT = `A post is one Markdown file with YAML front matter, as the Write app saves it:
---
title: "Post title"
description: "One-line summary"
date: 2026-12-14 10:30:00 +0700
lang: "vi"            (or "en")
tags:
  - "Tag one"
pin: false
toc: false
---
Body in Markdown…

New files are named YYYY-MM-DD-slug.md (the date of the post, a lowercase ASCII slug with hyphens). Read an existing post first and follow its front matter. Photos cannot be added from here: use the Write app for them.`;

function within(path: string, dir: string): boolean {
  if (!path || path.length > 300 || UNSAFE_PATH.test(path) || !MARKDOWN.test(path) || !path.startsWith(`${dir}/`)) {
    return false;
  }
  return !path.split("/").some((segment) => segment === "" || segment === "." || segment === "..");
}

function stringArg(args: Record<string, unknown>, key: string, optional = false): string {
  const value = args[key];
  if (value === undefined && optional) {
    return "";
  }
  if (typeof value !== "string") {
    throw new ToolError(`${key} must be a string.`);
  }
  return value;
}

function checkedMarkdown(markdown: string): string {
  if (!markdown.trim()) {
    throw new ToolError("markdown is empty.");
  }
  if (markdown.length > MAX_MARKDOWN) {
    throw new ToolError("This post is too long to save from here (max ~1 MB of text).");
  }
  if (!frontMatter(markdown)) {
    throw new ToolError("The post needs YAML front matter between --- lines at the top, with at least a title and a date.");
  }
  return markdown.endsWith("\n") ? markdown : `${markdown}\n`;
}

function checkedSha(args: Record<string, unknown>, path: string): string {
  const sha = stringArg(args, "sha");
  if (sha && !SHA.test(sha)) {
    throw new ToolError("sha must be the 40-character sha read_post returned, or \"\" for a new file.");
  }
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (!sha && !NEW_NAME.test(name)) {
    throw new ToolError("Name a new file YYYY-MM-DD-slug.md.");
  }
  return sha;
}

function titleOf(markdown: string): string {
  const yaml = frontMatter(markdown)?.yaml ?? "";
  return frontField(yaml, "title")?.text.trim().slice(0, 120) || "untitled";
}

function toBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

function friendly(cause: unknown): never {
  if (cause instanceof GitHubError && cause.status === 409) {
    throw new ToolError(`${cause.message} (Call read_post again for the current version and its sha.)`);
  }
  throw cause instanceof Error ? cause : new Error(String(cause));
}

export function writeTools(ctx: McpContext): McpTool[] {
  const listed = (texts: { path: string; text: string }[], dir: string) =>
    texts
      .filter(({ path }) => path.startsWith(`${dir}/`) && MARKDOWN.test(path))
      .map(({ path, text }) => {
        const file = ctx.siteFile(path, text);
        return { path: file.path, title: file.title, date: file.date, hidden: file.hidden, pin: file.pin };
      })
      .sort((a, b) => b.date.localeCompare(a.date) || a.path.localeCompare(b.path));

  const save = async (path: string, markdown: string, sha: string, verb: string, remove: { path: string; sha: string } | null) => {
    try {
      const result = await commitFiles({
        token: ctx.token,
        repo: ctx.repo,
        branch: ctx.branch,
        message: `post: ${verb} ${titleOf(markdown)} (from Claude)`,
        files: [{ path, contentBase64: toBase64(markdown) }],
        expect: [{ path, sha }, ...(remove ? [remove] : [])],
        remove: remove ? [remove.path] : [],
      });
      return { ok: true, path, sha: result.shas[path], commit: result.commitUrl, ...(remove ? { removed: remove.path } : {}) };
    } catch (cause) {
      friendly(cause);
    }
  };

  return [
    {
      name: "list_posts",
      title: "List posts and drafts",
      description: `List the blog's published posts (${ctx.postsDir}) and drafts (${ctx.draftsDir}) on ${ctx.repo}@${ctx.branch}, newest first: path, title, date, hidden, pin.`,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, openWorldHint: false },
      run: async () => {
        const texts = await readTexts(ctx.token, ctx.repo, ctx.branch, [ctx.postsDir, ctx.draftsDir]);
        return { site: ctx.siteUrl, posts: listed(texts, ctx.postsDir), drafts: listed(texts, ctx.draftsDir) };
      },
    },
    {
      name: "read_post",
      title: "Read a post or draft",
      description: "Read one post or draft as Markdown with its front matter. Returns its sha, which save_draft and publish_post need to change it.",
      inputSchema: {
        type: "object",
        properties: { path: { type: "string", description: `A path from list_posts, e.g. ${ctx.postsDir}/2026-12-01-slug.md` } },
        required: ["path"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
      run: async (args) => {
        const path = stringArg(args, "path").replace(/^\/+/, "");
        if (!within(path, ctx.postsDir) && !within(path, ctx.draftsDir)) {
          throw new ToolError(`Only Markdown files in ${ctx.postsDir}/ or ${ctx.draftsDir}/ can be read.`);
        }
        const file = await readTextFile(ctx.token, ctx.repo, ctx.branch, path);
        if (!file) {
          throw new ToolError(`No such file on ${ctx.repo}@${ctx.branch}: ${path}`);
        }
        return { path, sha: file.sha, markdown: file.markdown };
      },
    },
    {
      name: "list_tags",
      title: "List the blog's tags",
      description: "List the tags the blog already uses, with how many posts carry each, so a post can reuse them.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, openWorldHint: true },
      run: async () => {
        if (!ctx.siteUrl) {
          return { tags: [] };
        }
        const response = await fetch(`${ctx.siteUrl.replace(/\/+$/, "")}/topics.json`, { headers: { accept: "application/json" } });
        if (!response.ok) {
          throw new ToolError(`The site's tag list did not load (HTTP ${response.status}).`);
        }
        const body = (await response.json()) as { tags?: { title?: unknown; count?: unknown }[] };
        return {
          tags: (Array.isArray(body.tags) ? body.tags : [])
            .filter((tag) => typeof tag?.title === "string")
            .map((tag) => ({ title: tag.title, count: Number(tag.count) || 0 })),
        };
      },
    },
    {
      name: "save_draft",
      title: "Save a draft",
      description: `Create or update a draft in ${ctx.draftsDir}/. Drafts are not shown on the site. Pass sha "" for a new draft, or the sha from read_post to update one (a newer version on the site is never overwritten).\n\n${FORMAT}`,
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: `${ctx.draftsDir}/YYYY-MM-DD-slug.md` },
          markdown: { type: "string", description: "The whole file: front matter and body." },
          sha: { type: "string", description: "\"\" for a new draft, or the sha read_post returned." },
        },
        required: ["path", "markdown", "sha"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      run: async (args) => {
        const path = stringArg(args, "path").replace(/^\/+/, "");
        if (!within(path, ctx.draftsDir)) {
          throw new ToolError(`Drafts go in ${ctx.draftsDir}/ as Markdown files.`);
        }
        const sha = checkedSha(args, path);
        return save(path, checkedMarkdown(stringArg(args, "markdown")), sha, sha ? "update draft" : "draft", null);
      },
    },
    {
      name: "publish_post",
      title: "Publish a post",
      description: `Publish a post on ${ctx.siteUrl || "the blog"}: create or update a file in ${ctx.postsDir}/, which goes live for everyone once the site rebuilds. Before calling this, show the user the whole post and get their explicit yes. Pass sha "" for a new post, or the sha from read_post to update one. To publish a draft, also pass draft_path and draft_sha: the draft is removed in the same commit.\n\n${FORMAT}`,
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: `${ctx.postsDir}/YYYY-MM-DD-slug.md` },
          markdown: { type: "string", description: "The whole file: front matter and body." },
          sha: { type: "string", description: "\"\" for a new post, or the sha read_post returned." },
          draft_path: { type: "string", description: "Optional: the draft this post replaces." },
          draft_sha: { type: "string", description: "The draft's sha from read_post, with draft_path." },
        },
        required: ["path", "markdown", "sha"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
      run: async (args) => {
        const path = stringArg(args, "path").replace(/^\/+/, "");
        if (!within(path, ctx.postsDir)) {
          throw new ToolError(`Posts go in ${ctx.postsDir}/ as Markdown files.`);
        }
        const sha = checkedSha(args, path);
        const draftPath = stringArg(args, "draft_path", true).replace(/^\/+/, "");
        let draft: { path: string; sha: string } | null = null;
        if (draftPath) {
          const draftSha = stringArg(args, "draft_sha", true);
          if (!within(draftPath, ctx.draftsDir) || !SHA.test(draftSha)) {
            throw new ToolError(`draft_path must be a draft in ${ctx.draftsDir}/ and draft_sha its sha from read_post.`);
          }
          draft = { path: draftPath, sha: draftSha };
        }
        return save(path, checkedMarkdown(stringArg(args, "markdown")), sha, sha ? "update" : "publish", draft);
      },
    },
  ];
}

const INSTRUCTIONS =
  "Write is Steve's blog editor. These tools read the blog's posts and drafts and save Markdown files to its GitHub repository. save_draft is private; publish_post makes a post public, so show the user the full post and get a clear yes before calling it. Keep the author's voice and the front matter of existing posts.";

export async function handleMcp(request: Request, env: McpEnv, ctx: Omit<McpContext, "token" | "repo" | "branch" | "siteUrl">): Promise<Response> {
  const json = (status: number, message: string, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify({ error: message }), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
  const expected = (env.MCP_TOKEN ?? "").trim();
  if (!expected) {
    return json(404, "Not found.");
  }
  if (!(await ctx.sameSecret(expected, bearer(request)))) {
    return json(401, "Unauthorized.", { "www-authenticate": "Bearer" });
  }
  const token = (env.GITHUB_TOKEN ?? "").trim();
  if (!token || !env.BLOG_REPO) {
    return json(501, "This deployment has no GITHUB_TOKEN or BLOG_REPO, so it cannot reach the blog.");
  }
  if (env.SOURCE_RATE) {
    const { success } = await env.SOURCE_RATE.limit({ key: `mcp:${request.headers.get("cf-connecting-ip") ?? ""}` });
    if (!success) {
      return json(429, "Too many requests. Wait a minute and try again.");
    }
  }
  const tools = writeTools({
    ...ctx,
    token,
    repo: env.BLOG_REPO,
    branch: env.BLOG_BRANCH || "main",
    siteUrl: env.SITE_URL || "",
  });
  return serveMcp(request, { name: "write", version: "1.0.0", instructions: INSTRUCTIONS, tools });
}
