// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { sentenceAt } from "./dim.ts";

let root: HTMLElement;

beforeEach(() => {
  root = document.createElement("div");
  document.body.replaceChildren(root);
});

const text = (selector: string, index = 0) => {
  const walker = document.createTreeWalker(root.querySelector(selector)!, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    nodes.push(node as Text);
  }
  return nodes[index]!;
};

describe("sentenceAt", () => {
  it("lights the sentence the caret is in", () => {
    root.innerHTML = "<p>First one. Second one here. Third.</p>";
    expect(sentenceAt(root, text("p"), 15, "en")?.toString()).toBe("Second one here.");
  });

  it("gives the caret at a sentence's start to that sentence", () => {
    root.innerHTML = "<p>First one. Second one.</p>";
    expect(sentenceAt(root, text("p"), 11, "en")?.toString()).toBe("Second one.");
  });

  it("keeps the last sentence lit with the caret at the very end", () => {
    root.innerHTML = "<p>First one. Second one.</p>";
    expect(sentenceAt(root, text("p"), 22, "en")?.toString()).toBe("Second one.");
  });

  it("spans inline marks and links", () => {
    root.innerHTML = '<p>Intro. <strong>Bold</strong> start <a href="#">a link</a>. End.</p>';
    expect(sentenceAt(root, text("a"), 2, "en")?.toString()).toBe("Bold start a link.");
  });

  it("stays inside one list item and skips a nested list", () => {
    root.innerHTML = "<ul><li>Outer one. Outer two.<ul><li>Inner.</li></ul></li><li>Next item.</li></ul>";
    expect(sentenceAt(root, text("li"), 14, "en")?.toString()).toBe("Outer two.");
    expect(sentenceAt(root, text("li li"), 2, "en")?.toString()).toBe("Inner.");
  });

  it("lights a whole code block", () => {
    root.innerHTML = "<pre><code>a = 1. b = 2.</code></pre>";
    expect(sentenceAt(root, text("pre"), 2, "en")?.toString()).toBe("a = 1. b = 2.");
  });

  it("finds nothing in an empty paragraph or outside the post", () => {
    root.innerHTML = "<p><br></p>";
    expect(sentenceAt(root, root.querySelector("p")!, 0, "en")).toBeNull();
    const outside = document.createElement("p");
    outside.textContent = "Elsewhere.";
    document.body.append(outside);
    expect(sentenceAt(root, outside.firstChild!, 2, "en")).toBeNull();
  });
});
