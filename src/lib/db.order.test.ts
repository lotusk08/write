import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Draft } from "./db.ts";

// A small stand-in for IndexedDB that fires the transaction's complete event
// before the request's success event, as Chrome can for large drafts. Reading
// request.result before success throws, as Chrome does.
class FakeRequest<T> {
  readyState: "pending" | "done" = "pending";
  error: DOMException | null = null;
  onsuccess: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onupgradeneeded: (() => void) | null = null;
  private value: T | undefined;
  get result(): T {
    if (this.readyState !== "done") {
      throw new DOMException(
        "Failed to read the 'result' property from 'IDBRequest': The request has not finished.",
        "InvalidStateError",
      );
    }
    return this.value as T;
  }
  finish(value: T) {
    this.value = value;
    this.readyState = "done";
    this.onsuccess?.();
  }
}

const stores = new Map<string, Map<string, unknown>>();

class FakeTransaction {
  oncomplete: (() => void) | null = null;
  onabort: (() => void) | null = null;
  error: DOMException | null = null;
  private pending: (() => void)[] = [];
  constructor(private name: string) {
    setTimeout(() => {
      this.oncomplete?.();
      for (const finish of this.pending) {finish();}
    });
  }
  objectStore() {
    const kept = stores.get(this.name)!;
    const request = <T>(work: () => T) => {
      const req = new FakeRequest<T>();
      this.pending.push(() => req.finish(work()));
      return req;
    };
    return {
      get: (id: string) => request(() => structuredClone(kept.get(id))),
      getAll: () => request(() => structuredClone([...kept.values()])),
      put: (value: { id: string }) => request(() => (kept.set(value.id, structuredClone(value)), value.id)),
      delete: (id: string) => request(() => void kept.delete(id)),
    };
  }
}

const fakeDb = {
  objectStoreNames: { contains: (name: string) => stores.has(name) },
  createObjectStore: (name: string) => stores.set(name, new Map()),
  transaction: (name: string) => new FakeTransaction(name),
};

beforeAll(() => {
  vi.stubGlobal("indexedDB", {
    open: () => {
      const req = new FakeRequest<typeof fakeDb>();
      setTimeout(() => {
        const success = req.onsuccess;
        req.onsuccess = null;
        req.finish(fakeDb);
        req.onupgradeneeded?.();
        success?.();
      });
      return req;
    },
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

const draft = (id: string, text: string) =>
  ({ id, title: "", slug: "", doc: { type: "doc", content: [{ type: "text", text }] }, meta: {}, createdAt: 0, updatedAt: 0 }) as unknown as Draft;

describe("when the transaction completes before its request", () => {
  it("still saves and loads drafts", async () => {
    const { draftStore, storesDrafts } = await import("./db.ts");
    expect(await storesDrafts()).toBe(true);
    expect(await draftStore.put(draft("a", "one"))).toBe("a");
    await draftStore.put(draft("b", "two"));
    expect((await draftStore.get("a"))?.doc.content?.[0].text).toBe("one");
    expect((await draftStore.all()).map((item) => item.id)).toEqual(["a", "b"]);
    await draftStore.remove("b");
    expect((await draftStore.all()).map((item) => item.id)).toEqual(["a"]);
  });
});
