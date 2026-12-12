import type { JSONContent } from "../editor/doc.ts";
import type { PostMeta, PublishResult, SitePhoto } from "../../shared/types.ts";
import { fetchSitePhotos, publish, uploadPhoto } from "./api.ts";
import { becomesWebp, toWebp } from "./webp.ts";
import type { Draft, StoredImage } from "./db.ts";
import { draftStore, imageStore, isLocalSrc, localId, storesDrafts } from "./db.ts";
import { blobToBase64, extensionFor, keepsLocation, MAX_UPLOAD_BYTES, tooBig, withoutLocation } from "./images.ts";
import { buildPostFile } from "./markdown.ts";
import { originalSrc } from "./site.ts";
import { videoKeysIn } from "../../shared/media.ts";
import { decoded, servedName, stem, trimSlashes } from "../../shared/paths.ts";
import type { Settings } from "./settings.ts";
import { datePrefix, slugify } from "./text.ts";

interface PlannedPhoto {
  path: string;
  blob: Blob;
  src: string;
  alt: string;
  webp: boolean;
  type?: string;
}

export interface PublishWarning {
  kind: "title" | "date" | "hidden" | "alt" | "description" | "missing" | "unguarded" | "size" | "stale" | "existing" | "retry" | "uploading";
  text: string;
  src?: string;
  blocks?: boolean;
}

export interface PublishPlan {
  slug: string;
  markdownPath: string;
  markdown: string;
  photos: PlannedPhoto[];
  renames: { path: string; sha: string }[];
  remove: string[];
  redirects: [string, string][];
  moved: [string, string][];
  imageUrls: Map<string, string>;
  skippedImages: string[];
  warnings: PublishWarning[];
  expect?: { path: string; sha: string }[];
  retire?: string[];
  keep?: string[];
  sweep?: boolean;
}

const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

function calendarDay(date: string): boolean {
  const day = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  return day !== null && new Date(Date.UTC(+day[1], +day[2] - 1, +day[3])).toISOString().startsWith(day[0]);
}

const HIDDEN = /^hidden:[ \t]*(?:true|True|TRUE)(?:[ \t]+#.*)?[ \t]*$/;

function frontMatterWarnings(meta: PostMeta): PublishWarning[] {
  return [
    ...(meta.title.trim() ? [] : [{ kind: "title" as const, blocks: true, text: "The post has no title, and the site's build stops on one without." }]),
    ...(calendarDay(meta.date)
      ? []
      : [{ kind: "date" as const, blocks: true, text: "The date is not a day on the calendar, and the site's build stops on it. Write it as 2026-10-18 09:00 +0700." }]),
    ...(meta.extra?.some((line) => HIDDEN.test(line))
      ? [{ kind: "hidden" as const, text: "The post says hidden: true, so the site's build leaves it out and it will not be live." }]
      : []),
  ];
}

function warningsFor(draft: Draft, photos: PlannedPhoto[], skipped: string[], guarded: boolean, post: boolean): PublishWarning[] {
  return [
    ...(post ? frontMatterWarnings(draft.meta) : []),
    ...photos
      .filter((photo) => !photo.webp && tooBig(photo.blob))
      .map((photo): PublishWarning => ({
        kind: "size",
        src: photo.src,
        blocks: true,
        text: `${fileName(photo.path)} is ${megabytes(photo.blob.size)}; one photo can be ${megabytes(MAX_UPLOAD_BYTES)} at most, and this format is not reduced.`,
      })),
    ...photos
      .filter((photo) => !photo.alt.trim())
      .map((photo): PublishWarning => ({
        kind: "alt",
        src: photo.src,
        text: `A photo has no alt text, so it is named ${fileName(photo.path)}. Add some to name it.`,
      })),
    ...(skipped.length
      ? [{ kind: "missing" as const, text: `${skipped.length} photo(s) are missing from this browser's storage and will not be uploaded.` }]
      : []),
    ...(draft.meta.description?.trim() ? [] : [{ kind: "description" as const, text: "The post has no description." }]),
    ...(guarded
      ? []
      : [{ kind: "unguarded" as const, text: "This copy cannot tell whether the post changed on the site since it was opened. Open it again from the site to be safe." }]),
  ];
}

interface PlannedImage {
  src: string;
  baseName: string;
  alt?: string;
  stored?: StoredImage;
  site?: SitePhoto;
}

function collectImages(doc: JSONContent): Map<string, string> {
  const images = new Map<string, string>();
  const walk = (node: JSONContent) => {
    if (node.type === "image" && node.attrs?.src) {
      const src = originalSrc(String(node.attrs.src));
      if (!images.has(src)) {
        images.set(src, String(node.attrs.alt ?? ""));
      }
    }
    node.content?.forEach(walk);
  };
  walk(doc);
  return images;
}

const NAME_LENGTH = 50;

function altSlug(alt: string): string {
  const slug = slugify(alt);
  if (slug.length <= NAME_LENGTH) {
    return slug;
  }
  const cut = slug.slice(0, NAME_LENGTH + 1);
  return (cut.includes("-") ? cut.slice(0, cut.lastIndexOf("-")) : cut.slice(0, NAME_LENGTH)).replace(/-+$/, "");
}

export function photoName(slug: string, alt: string, taken: Set<string>, unnamed = ""): string {
  const base = altSlug(alt) || (unnamed ? `${slug}-${unnamed}` : "");
  let name = base;
  for (let next = base ? 2 : 1; !name || taken.has(name); next += 1) {
    name = base ? `${base}-${next}` : `${slug}-${next}`;
  }
  taken.add(name);
  return name;
}

function followsAlt(name: string, slug: string, words: string): boolean {
  return [words, `${slug}-${words}`].some(
    (named) => name === named || (name.startsWith(`${named}-`) && /^\d+$/.test(name.slice(named.length + 1))),
  );
}

export function namedSlug(draft: Pick<Draft, "slug" | "meta">): string {
  return draft.slug.replace(/-+$/, "") || slugify(draft.meta.title);
}

export function draftSlug(draft: Draft): string {
  return namedSlug(draft) || "untitled";
}

function fileOf(src: string, dir: string): string | null {
  const prefix = `/${dir}/`;
  const file = src.startsWith(prefix) ? src.slice(prefix.length).split(/[?#]/)[0] : "";
  return file && !file.includes("/") ? decoded(file) : null;
}

export async function planImages(
  draft: Draft,
  slug: string,
  dir: string,
  site: SitePhoto[],
  redirected: string[] = [],
): Promise<PlannedImage[]> {
  const cover = draft.meta.cover;
  const photos = new Map<string, string>();
  if (cover?.path) {
    photos.set(originalSrc(cover.path), cover.alt);
  }
  for (const [src, alt] of collectImages(draft.doc)) {
    if (!photos.has(src)) {
      photos.set(src, alt);
    }
  }
  const remote = [...photos.keys()].filter((src) => !isLocalSrc(src));
  const taken = new Set(
    [...site.map((photo) => photo.name), ...redirected, ...remote.map((src) => fileOf(src, dir) ?? "")].map(stem),
  );
  taken.delete("");

  const renames: PlannedImage[] = [];
  for (const src of remote) {
    const file = fileOf(src, dir);
    const words = altSlug(photos.get(src) ?? "");
    const found = file && words ? (site.find((photo) => photo.name === file) ?? site.find((photo) => stem(photo.name) === stem(file))) : undefined;
    if (found && !followsAlt(stem(found.name), slug, words)) {
      renames.push({ src, baseName: "", site: found });
    }
  }
  const named = new Map<string, string>();
  for (const rename of renames) {
    const name = rename.site!.name;
    rename.baseName = named.get(name) ?? photoName(slug, photos.get(rename.src) ?? "", taken);
    named.set(name, rename.baseName);
  }

  const planned = renames;
  for (const [src, alt] of photos) {
    if (isLocalSrc(src)) {
      const baseName = photoName(slug, alt, taken, src === cover?.path ? "cover" : "");
      planned.push({ src, alt, baseName, stored: await imageStore.get(localId(src)) });
    }
  }
  return planned;
}

function metaWithCover(draft: Draft, imageUrls: Map<string, string>) {
  const cover = draft.meta.cover;
  if (!cover?.path) {
    return draft.meta;
  }
  const path = originalSrc(cover.path);
  const resolved = imageUrls.get(path) ?? (isLocalSrc(path) ? undefined : path);
  return { ...draft.meta, cover: resolved ? { ...cover, path: resolved } : null };
}

function imagePaths(settings: Settings): { dir: string; url: string } {
  const dir = trimSlashes(settings.imagesDir);
  return { dir, url: dir.replace(/^public\//, "") };
}

function markdownPathFor(draft: Draft, settings: Settings, slug: string): string {
  const dir = trimSlashes(settings.publishTarget === "drafts" ? settings.draftsDir : settings.postsDir);
  return `${dir}/${datePrefix(draft.meta.date)}-${slug}.md`;
}

export function leavesDraft(draft: Draft, settings: Settings, markdownPath: string): boolean {
  return Boolean(draft.publishedPath?.startsWith(`${trimSlashes(settings.draftsDir)}/`)) && draft.publishedPath !== markdownPath;
}

export async function markdownForExport(draft: Draft, settings: Settings): Promise<string> {
  const slug = draftSlug(draft);
  const images = imagePaths(settings);
  const imageUrls = new Map<string, string>();

  for (const image of await planImages(draft, slug, images.url, [])) {
    if (image.stored) {
      const extension = extensionFor(image.stored.type, image.stored.name);
      imageUrls.set(image.src, `/${images.url}/${image.baseName}.${extension}`);
    }
  }

  return buildPostFile(metaWithCover(draft, imageUrls), draft.doc, {
    resolveImage: (src) => imageUrls.get(src) ?? src,
  });
}

const MAX_KEEP = 500;

async function videoPlan(draft: Draft, markdown: string): Promise<{ retire: string[]; keep: string[]; sweep: boolean }> {
  // Drafts held only in this tab say nothing of those the browser kept before
  // it stopped storing: no sweep, so their videos stay.
  const others = (await storesDrafts()) ? await draftStore.all().catch(() => null) : null;
  if (!others) {
    return { retire: [], keep: [], sweep: false };
  }
  const elsewhere = new Set(others.filter((other) => other.id !== draft.id).flatMap((other) => videoKeysIn(JSON.stringify(other.doc))));
  const used = new Set(videoKeysIn(markdown));
  return {
    retire: (draft.videos ?? []).filter((key) => !used.has(key) && !elsewhere.has(key)).slice(0, 50),
    keep: [...elsewhere].slice(0, MAX_KEEP),
    sweep: elsewhere.size <= MAX_KEEP,
  };
}

export async function buildPublishPlan(draft: Draft, settings: Settings): Promise<PublishPlan> {
  const slug = draftSlug(draft);
  const images = imagePaths(settings);
  const photos: PublishPlan["photos"] = [];
  const renames: PublishPlan["renames"] = [];
  const remove: string[] = [];
  const redirects: [string, string][] = [];
  const moved: [string, string][] = [];
  const imageUrls = new Map<string, string>();
  const skippedImages: string[] = [];
  const markdownPath = markdownPathFor(draft, settings, slug);
  const leaves = leavesDraft(draft, settings, markdownPath);
  const own = leaves && draft.publishedPath ? [markdownPath, draft.publishedPath] : [markdownPath];
  const any = Boolean(draft.meta.cover?.path) || collectImages(draft.doc).size > 0;

  const site = any ? await fetchSitePhotos(own) : { files: [], redirected: [] };
  const renamed = new Set<string>();
  for (const image of await planImages(draft, slug, images.url, site.files, site.redirected)) {
    if (image.site) {
      const file = `${image.baseName}${/\.[^.]*$/.exec(image.site.name)?.[0] ?? ""}`;
      imageUrls.set(image.src, `/${images.url}/${file}`);
      if (renamed.has(image.site.name)) {
        continue;
      }
      renamed.add(image.site.name);
      renames.push({ path: `${images.dir}/${file}`, sha: image.site.sha });
      if (!image.site.shared) {
        remove.push(`${images.dir}/${image.site.name}`);
        redirects.push([image.site.name, file].map((name) => `/${images.url}/${encodeURIComponent(servedName(name))}`) as [string, string]);
      }
      moved.push([image.site.name, file]);
      continue;
    }
    if (!image.stored) {
      skippedImages.push(image.src);
      continue;
    }
    const type = image.stored.blob.type || image.stored.type;
    const webp = becomesWebp(type);
    const file = `${image.baseName}.${webp ? "webp" : extensionFor(image.stored.type, image.stored.name)}`;
    photos.push({ path: `${images.dir}/${file}`, blob: image.stored.blob, src: image.src, alt: image.alt ?? "", webp, type });
    imageUrls.set(image.src, `/${images.url}/${file}`);
  }

  const markdown = buildPostFile(metaWithCover(draft, imageUrls), draft.doc, {
    resolveImage: (src) => imageUrls.get(src) ?? src,
  });
  if (leaves) {
    remove.push(draft.publishedPath!);
  }
  const source = draft.publishedPath && draft.publishedSha && (draft.publishedPath === markdownPath || leaves)
    ? [{ path: draft.publishedPath, sha: draft.publishedSha }]
    : [];
  const expect = [...(draft.publishedPath === markdownPath ? [] : [{ path: markdownPath, sha: "" }]), ...source];
  const warnings = warningsFor(draft, photos, skippedImages, !draft.publishedPath || source.length > 0, settings.publishTarget === "posts");
  return {
    slug,
    markdownPath,
    markdown,
    photos,
    renames,
    remove,
    redirects,
    moved,
    imageUrls,
    skippedImages,
    warnings,
    expect: expect.length ? expect : undefined,
    ...(await videoPlan(draft, markdown)),
  };
}

async function ready(photo: PlannedPhoto): Promise<Blob> {
  if (!photo.webp) {
    return withoutLocation(photo.blob);
  }
  try {
    return await toWebp(photo.blob, photo.type);
  } catch (cause) {
    throw new Error(`Could not turn ${fileName(photo.path)} into WebP: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

export async function sendPlan(
  plan: PublishPlan,
  message: string,
  progress: (done: number) => void,
  signal?: AbortSignal,
): Promise<PublishResult> {
  const big = plan.photos.find((photo) => !photo.webp && tooBig(photo.blob));
  if (big) {
    throw new Error(`${fileName(big.path)} is ${megabytes(big.blob.size)}; one photo can be ${megabytes(MAX_UPLOAD_BYTES)} at most.`);
  }
  const placed = plan.photos.find((photo) => !photo.webp && keepsLocation(photo.blob));
  if (placed) {
    throw new Error(
      `${fileName(placed.path)} may hold where it was taken, which the app can take out of JPEG, PNG and WebP photos only: save it as one of those and add it again.`,
    );
  }
  const uploaded = [];
  for (const photo of plan.photos) {
    progress(uploaded.length);
    signal?.throwIfAborted();
    const sha = await uploadPhoto(await ready(photo), signal);
    uploaded.push({ path: photo.path, sha });
  }
  progress(uploaded.length);
  signal?.throwIfAborted();
  const markdown = { path: plan.markdownPath, contentBase64: await blobToBase64(new Blob([plan.markdown])) };
  return publish(
    {
      message,
      files: [markdown, ...uploaded, ...plan.renames],
      expect: plan.expect,
      remove: plan.remove,
      redirects: plan.redirects,
      ...(plan.retire?.length ? { retire: plan.retire } : {}),
      ...(plan.keep?.length ? { keep: plan.keep } : {}),
      ...(plan.sweep === false ? { sweep: false } : {}),
    },
  );
}

export async function printOf(markdown: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(markdown));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function draftPrint(draft: Pick<Draft, "meta" | "doc">): Promise<string> {
  return printOf(buildPostFile(draft.meta, draft.doc));
}

export function repointDoc(doc: JSONContent, urls: Map<string, string>): JSONContent {
  const src = doc.type === "image" ? doc.attrs?.src : undefined;
  const url = typeof src === "string" ? urls.get(src) : undefined;
  const node = url ? { ...doc, attrs: { ...doc.attrs, src: url } } : doc;
  return node.content ? { ...node, content: node.content.map((child) => repointDoc(child, urls)) } : node;
}

export function repointCover(meta: PostMeta, urls: Map<string, string>): PostMeta {
  const url = meta.cover?.path ? urls.get(meta.cover.path) : undefined;
  return url && meta.cover ? { ...meta, cover: { ...meta.cover, path: url } } : meta;
}

export function defaultCommitMessage(draft: Draft, isUpdate: boolean): string {
  const title = draft.meta.title || draft.title || "untitled";
  return `docs(post): ${isUpdate ? "update" : "add"} ${title}`;
}
