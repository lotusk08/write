import { describe, expect, it } from "vitest";
import { draftStore, imageStore, storesDrafts, type Draft } from "./db.ts";

// No indexedDB here, as in a profile that blocks site data: drafts live in memory.
const draft = (id: string, text: string) =>
  ({ id, title: "", slug: "", doc: { type: "doc", content: [{ type: "text", text }] }, meta: {}, createdAt: 0, updatedAt: 0 }) as unknown as Draft;

describe("where the browser stores nothing", () => {
  it("says so, and keeps drafts for the life of the tab", async () => {
    expect(await storesDrafts()).toBe(false);
    await draftStore.put(draft("a", "one"));
    await draftStore.put(draft("b", "two"));
    await draftStore.put(draft("a", "three"));
    expect((await draftStore.all()).map((item) => [item.id, item.doc.content?.[0].text])).toEqual([
      ["a", "three"],
      ["b", "two"],
    ]);
    await draftStore.remove("b");
    expect(await draftStore.get("b")).toBeUndefined();
    expect((await draftStore.all()).map((item) => item.id)).toEqual(["a"]);
  });

  it("hands out copies, as the database would", async () => {
    const original = draft("c", "kept");
    await draftStore.put(original);
    original.title = "changed after saving";
    const read = await draftStore.get("c");
    read!.title = "changed after reading";
    expect((await draftStore.get("c"))?.title).toBe("");
  });

  it("keeps photos too", async () => {
    await imageStore.put({ id: "p", name: "p.png", type: "image/png", blob: new Blob(["png"]), addedAt: 0 });
    expect((await imageStore.get("p"))?.blob.size).toBe(3);
    await imageStore.remove("p");
    expect(await imageStore.all()).toEqual([]);
  });
});
