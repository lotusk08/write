import type { JSONContent } from "../editor/doc.ts";
import type { PostMeta } from "../../shared/types.ts";
import type { SourceText } from "./source.ts";

export interface Draft {
  id: string;
  title: string;
  slug: string;
  doc: JSONContent;
  meta: PostMeta;
  createdAt: number;
  updatedAt: number;
  publishedPath?: string;
  publishedAt?: number;
  publishedSha?: string;
  publishedPrint?: string;
  shareToken?: string;
  shareOwner?: string | boolean;
  shareSeed?: Uint8Array;
  sourceText?: SourceText;
  videos?: string[];
}

export interface StoredImage {
  id: string;
  name: string;
  type: string;
  blob: Blob;
  addedAt: number;
  display?: Blob | null;
}

const DB_NAME = "write";
const DB_VERSION = 1;
const DRAFTS = "drafts";
const IMAGES = "images";

// Null when the browser keeps nothing for this site: a work profile that
// blocks site data, or a private window that refuses storage.
let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(DRAFTS)) {
        db.createObjectStore(DRAFTS, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(IMAGES)) {
        db.createObjectStore(IMAGES, { keyPath: "id" });
      }
    };
    request.onsuccess = () => {
      resolve(request.result);
      globalThis.setTimeout(() => void sweepImages().catch(() => undefined), SWEEP_DELAY_MS);
    };
    request.onerror = () => reject(request.error);
  }).catch((cause: unknown) => {
    console.warn("This browser will not store drafts here; they last until the tab closes.", cause);
    return null;
  });
  return dbPromise;
}

// Where the browser keeps nothing, drafts and photos live here until the tab
// closes. Copies go in and out, as they would with the database.
const memory: Record<string, Map<string, unknown>> = { [DRAFTS]: new Map(), [IMAGES]: new Map() };

/** False when the browser refused to store anything: drafts last only while the tab is open. */
export async function storesDrafts(): Promise<boolean> {
  return (await openDb()) !== null;
}

async function tx<T>(
  store: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
  inMemory: (kept: Map<string, unknown>) => T,
): Promise<T> {
  const db = await openDb();
  if (!db) {
    return inMemory(memory[store]);
  }
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const request = run(transaction.objectStore(store));
    // Read the result only once the request itself has succeeded. Chrome can
    // fire the transaction's complete event before that (large drafts are
    // read back in pieces), and reading request.result then throws
    // "The request has not finished". So wait for both events, in either order.
    let succeeded = false;
    let completed = false;
    let value: T;
    const settle = () => succeeded && completed && resolve(value);
    request.onsuccess = () => {
      value = request.result;
      succeeded = true;
      settle();
    };
    transaction.oncomplete = () => {
      completed = true;
      settle();
    };
    request.onerror = () => reject(request.error);
    transaction.onabort = () => reject(transaction.error ?? request.error);
  });
}

const allIn = <T>(kept: Map<string, unknown>) => structuredClone([...kept.values()]) as T[];
const oneIn = <T>(kept: Map<string, unknown>, id: string) => structuredClone(kept.get(id)) as T | undefined;
const keep = (kept: Map<string, unknown>, value: { id: string }) => (kept.set(value.id, structuredClone(value)), value.id);

export const draftStore = {
  all: () => tx<Draft[]>(DRAFTS, "readonly", (s) => s.getAll() as IDBRequest<Draft[]>, allIn),
  get: (id: string) =>
    tx<Draft | undefined>(DRAFTS, "readonly", (s) => s.get(id) as IDBRequest<Draft | undefined>, (kept) => oneIn(kept, id)),
  put: (draft: Draft) => tx<IDBValidKey>(DRAFTS, "readwrite", (s) => s.put(draft), (kept) => keep(kept, draft)),
  remove: async (id: string) => {
    const gone = await draftStore.get(id);
    await tx(DRAFTS, "readwrite", (s) => s.delete(id) as IDBRequest<undefined>, (kept) => void kept.delete(id));
    if (gone) {
      const kept = localIdsIn(await draftStore.all());
      await forgetImages([...localIdsIn([gone])].filter((image) => !kept.has(image)));
    }
  },
};

const unstored = new Map<string, StoredImage>();

export const imageStore = {
  get: async (id: string) =>
    unstored.get(id) ??
    tx<StoredImage | undefined>(IMAGES, "readonly", (s) => s.get(id) as IDBRequest<StoredImage | undefined>, (kept) => oneIn(kept, id)),
  put: (image: StoredImage) => tx<IDBValidKey>(IMAGES, "readwrite", (s) => s.put(image), (kept) => keep(kept, image)),
  remove: (id: string) => tx(IMAGES, "readwrite", (s) => s.delete(id) as IDBRequest<undefined>, (kept) => void kept.delete(id)),
  all: () => tx<StoredImage[]>(IMAGES, "readonly", (s) => s.getAll() as IDBRequest<StoredImage[]>, allIn),
};

export const LOCAL_PREFIX = "local:";

export function isLocalSrc(src: string | null | undefined): boolean {
  return typeof src === "string" && src.startsWith(LOCAL_PREFIX);
}

export function localId(src: string): string {
  return src.slice(LOCAL_PREFIX.length);
}

const LOCAL_ID = /local:([\w-]+)/g;
const SWEEP_DELAY_MS = 5000;
const SWEEP_AGE_MS = 24 * 60 * 60 * 1000;
const DISPLAY_WIDTH = 1600;
const DISPLAYABLE = /^image\/(jpeg|png|webp)$/;

export function localIdsIn(drafts: Draft[]): Set<string> {
  return new Set(drafts.flatMap((draft) => [...JSON.stringify([draft.doc, draft.meta]).matchAll(LOCAL_ID)].map((match) => match[1])));
}

async function forgetImages(ids: string[]): Promise<void> {
  for (const id of ids) {
    const url = objectUrls.get(id);
    if (url) {
      URL.revokeObjectURL(url);
      objectUrls.delete(id);
    }
    void displays.get(id)?.then((shown) => shown && URL.revokeObjectURL(shown));
    displays.delete(id);
    await imageStore.remove(id);
  }
}

async function sweepImages(now = Date.now()): Promise<void> {
  const kept = localIdsIn(await draftStore.all());
  const stale = (await imageStore.all()).filter((image) => !kept.has(image.id) && now - image.addedAt > SWEEP_AGE_MS);
  await forgetImages(stale.map((image) => image.id));
}

const objectUrls = new Map<string, string>();
const displays = new Map<string, Promise<string | null>>();
let drawing: Promise<unknown> = Promise.resolve();

export async function resolveLocalSrc(src: string): Promise<string | null> {
  const id = localId(src);
  const cached = objectUrls.get(id);
  if (cached) {
    return cached;
  }
  const image = await imageStore.get(id);
  if (!image) {
    return null;
  }
  const url = URL.createObjectURL(image.blob);
  objectUrls.set(id, url);
  return url;
}

async function displayCopy(blob: Blob): Promise<Blob | null> {
  if (!DISPLAYABLE.test(blob.type)) {
    return null;
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (image.naturalWidth <= DISPLAY_WIDTH) {
      return null;
    }
    const canvas = document.createElement("canvas");
    canvas.width = DISPLAY_WIDTH;
    canvas.height = Math.max(1, Math.round((image.naturalHeight / image.naturalWidth) * DISPLAY_WIDTH));
    const context = canvas.getContext("2d");
    if (!context) {
      return null;
    }
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const copy = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, blob.type === "image/png" ? "image/png" : "image/jpeg", 0.85),
    );
    return copy && copy.size < blob.size ? copy : null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function resolveDisplaySrc(src: string): Promise<string | null> {
  const id = localId(src);
  let shown = displays.get(id);
  if (!shown) {
    shown = imageStore.get(id).then(async (image) => {
      if (!image) {
        return null;
      }
      let display = image.display;
      if (display === undefined) {
        const drawn = drawing.then(() => displayCopy(image.blob));
        drawing = drawn;
        display = await drawn;
        void imageStore.put({ ...image, display }).catch(() => undefined);
      }
      return URL.createObjectURL(display ?? image.blob);
    });
    displays.set(id, shown);
  }
  return shown;
}

export function releaseDisplays(inUse: Set<string>): void {
  for (const [id, shown] of displays) {
    if (!inUse.has(id)) {
      void shown.then((url) => url && URL.revokeObjectURL(url));
      displays.delete(id);
    }
  }
}

export async function storeImageFile(file: File | Blob, name?: string): Promise<StoredImage> {
  const image: StoredImage = {
    id: crypto.randomUUID(),
    name: name || (file instanceof File ? file.name : "image.png"),
    type: file.type || "image/png",
    blob: file,
    addedAt: Date.now(),
  };
  try {
    await imageStore.put(image);
  } catch (cause) {
    console.error(`Could not store ${image.name}`, cause);
    unstored.set(image.id, image);
    notice(
      `This browser would not keep ${image.name} (private browsing cannot store photos). It stays in this tab only: publish before closing it, or use a normal window.`,
    );
  }
  return image;
}

export const NOTICE = "write:notice";

function notice(message: string): void {
  globalThis.dispatchEvent?.(new CustomEvent(NOTICE, { detail: message }));
}

const SNAPSHOT = "write:unsaved:";

type Snapshot = Partial<Pick<Draft, "title" | "slug" | "doc" | "meta">> & { at: number };

export function keepSnapshot(id: string, patch: Partial<Draft>, at = Date.now()): void {
  const { title, slug, doc, meta } = patch;
  if (doc === undefined && meta === undefined && title === undefined && slug === undefined) {
    return;
  }
  try {
    localStorage.setItem(SNAPSHOT + id, JSON.stringify({ title, slug, doc, meta, at } satisfies Snapshot));
  } catch {
    return;
  }
}

function forget(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    return;
  }
}

export async function restoreSnapshots(drafts: Draft[], put = draftStore.put): Promise<Draft[]> {
  let keys: string[];
  try {
    keys = Object.keys(localStorage).filter((key) => key.startsWith(SNAPSHOT));
  } catch {
    return drafts;
  }
  let restored = drafts;
  for (const key of keys) {
    try {
      const snapshot = JSON.parse(localStorage.getItem(key) ?? "null") as Snapshot | null;
      const draft = restored.find((item) => item.id === key.slice(SNAPSHOT.length));
      if (snapshot && draft && snapshot.at > draft.updatedAt) {
        const { at, ...patch } = snapshot;
        const next: Draft = { ...draft, ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)), updatedAt: at };
        await put(next);
        restored = restored.map((item) => (item.id === next.id ? next : item));
      }
    } catch {
      continue;
    } finally {
      forget(key);
    }
  }
  return restored;
}
