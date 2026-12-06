// @vitest-environment happy-dom
import { sanitizeHtml } from "@erag/text-editor-vue";
import { beforeEach, describe, expect, it } from "vitest";
import { markdownToDoc } from "../lib/import.ts";
import { docToMarkdown } from "../lib/markdown.ts";
import { docToHtml, htmlToDoc } from "./bridge.ts";
import { embedExtra, embedField, embedFromUrl, embedTag, isPlayerLink, mergeExtra, playableUrl, videoFields } from "./blog.ts";
import { toggleCodeBlock, toggleFilepath, toggleInline, toggleList, togglePlainQuote } from "./commands.ts";
import { sanitizerOptions } from "./config.ts";
import { handleInput, handleKeydown } from "./keys.ts";

let root: HTMLElement;

const markdown = () => docToMarkdown(htmlToDoc(sanitizeHtml(root.innerHTML, sanitizerOptions)));

function load(text: string): void {
  root.innerHTML = docToHtml(markdownToDoc(text), { display: (src) => src });
}

function raw(text: string): void {
  root.innerHTML = "<p></p>";
  root.firstElementChild?.append(text);
}

function caretAfter(text: string): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = (node as Text).data.indexOf(text);
    if (at !== -1) {
      const range = document.createRange();
      range.setStart(node, at + text.length);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      return;
    }
  }
  throw new Error(`no text ${text}`);
}

const typed = (data: string) => handleInput(root, new InputEvent("input", { inputType: "insertText", data }));

function selectText(text: string): void {
  caretAfter(text);
  const range = window.getSelection()!.getRangeAt(0);
  range.setStart(range.startContainer, range.startOffset - text.length);
}

const WRAPS: Record<string, string> = { bold: "b", italic: "i", strikeThrough: "strike", createLink: "a" };

function execCommand(command: string, _ui?: boolean, value?: string): boolean {
  const range = window.getSelection()?.getRangeAt(0);
  if (!range) {
    return false;
  }
  if (command === "insertText") {
    range.deleteContents();
    const node = range.startContainer;
    const text = value ?? "";
    if (node.nodeType === 3) {
      (node as Text).insertData(range.startOffset, text);
      range.setStart(node, range.startOffset + text.length);
    } else {
      const inserted = document.createTextNode(text);
      range.insertNode(inserted);
      range.setStart(inserted, text.length);
    }
    range.collapse(true);
    return true;
  }
  const listTag = { insertOrderedList: "ol", insertUnorderedList: "ul" }[command];
  const block = (range.startContainer.nodeType === 1 ? (range.startContainer as Element) : range.startContainer.parentElement)?.closest("p");
  if (listTag && block) {
    const list = document.createElement(listTag);
    const item = document.createElement("li");
    item.append(...block.childNodes);
    list.append(item);
    block.replaceWith(list);
    const start = item.firstChild ?? item;
    window.getSelection()?.collapse(start, 0);
    return true;
  }
  const tag = WRAPS[command];
  if (!tag || range.collapsed) {
    return false;
  }
  const element = document.createElement(tag);
  if (value) {
    element.setAttribute("href", value);
  }
  range.surroundContents(element);
  range.selectNodeContents(element);
  return true;
}

beforeEach(() => {
  document.body.innerHTML = '<div contenteditable="true"></div>';
  root = document.body.firstElementChild as HTMLElement;
  Object.assign(document, { execCommand, queryCommandState: () => false });
});

describe("quotes", () => {
  it("quotes a paragraph and lifts it again", () => {
    load("one\n\ntwo");
    caretAfter("two");
    togglePlainQuote(root);
    expect(markdown()).toBe("one\n\n> two");
    togglePlainQuote(root);
    expect(markdown()).toBe("one\n\ntwo");
  });

  it("⌘⇧B lifts a callout entirely, not just its kind", () => {
    load("> a tip\n{: .tip}");
    caretAfter("a tip");
    handleKeydown(root, new KeyboardEvent("keydown", { metaKey: true, shiftKey: true, code: "KeyB", key: "B" }));
    expect(markdown()).toBe("a tip");
  });

  it("reads back a quote holding a photo, a list and a nested quote", () => {
    const text = "> ![Hồ Gươm](/assets/img/post/a.webp)\n>\n> - item\n>\n> > inner";
    load(text);
    expect(markdown()).toBe(text);
  });
});

describe("marks typed in Markdown", () => {
  for (const [written, tag] of [
    ["**bold**", "b"],
    ["*soft*", "i"],
    ["_soft_", "i"],
    ["~~gone~~", "strike"],
    ["`code`", "code"],
  ] as const) {
    it(`${written} becomes <${tag}>`, () => {
      raw(`say ${written}`);
      caretAfter(written);
      typed(written.slice(-1));
      expect(root.querySelector(tag)?.textContent).toBe(written.replace(/[*_~`]/g, ""));
      expect(markdown()).toContain(tag === "i" ? "*soft*" : written);
    });
  }

  it("types on outside a bold WebKit keeps typing into", () => {
    raw("say **b**");
    caretAfter("**b**");
    typed("*");
    const bold = root.querySelector("b") as HTMLElement;
    bold.append(" c");
    typed("c");
    expect(markdown()).toBe("say **b** c");
  });

  it("leaves ==text== as typed, highlight being no tool any more", () => {
    raw("say ==bright==");
    caretAfter("==bright==");
    typed("=");
    expect(root.querySelector("mark")).toBeNull();
    expect(markdown()).toBe("say ==bright==");
  });

  it("types on outside a code it just made", () => {
    raw("say `x`");
    caretAfter("`x`");
    typed("`");
    const code = root.querySelector("code") as HTMLElement;
    code.append(" y");
    typed("y");
    expect(markdown()).toBe("say `x` y");
  });

  it("[text](address) becomes a link, an image's ![…](…) does not", () => {
    raw("see [t](https://x.com)");
    caretAfter(")");
    typed(")");
    expect(markdown()).toBe("see [t](https://x.com)");
    raw("![a](b.png)");
    caretAfter(")");
    typed(")");
    expect(root.querySelector("a")).toBeNull();
  });

  it("`x`{.path} makes the code a file path; kramdown's older `x`{: .path} stays text", () => {
    for (const [typedList, written] of [
      ["{.path}", "open `a/b`{.path}"],
      ["{: .path}", "open `a/b`\\{: .path}"],
    ]) {
      raw("open `a/b`");
      caretAfter("`a/b`");
      typed("`");
      root.querySelector("code")?.after(typedList);
      caretAfter(typedList);
      typed("}");
      expect(markdown()).toBe(written);
    }
  });

  it("leaves snake_case_names, spaced stars, half-closed bold and Vietnamese mid-word marks alone", () => {
    for (const text of ["snake_case_", "a * b *", "**half*", "Hồ_Chí_", "ồ*b*"]) {
      raw(text);
      caretAfter(text);
      typed(text.slice(-1));
      expect(root.querySelector("em, strong")).toBeNull();
    }
  });

  it("does nothing inside code", () => {
    load("```\n**x**\n```");
    caretAfter("**x**");
    typed("*");
    expect(root.querySelector("strong")).toBeNull();
  });
});

describe("⌘ shortcuts", () => {
  it("⌘E is inline code", () => {
    load("word");
    const range = document.createRange();
    range.selectNodeContents(root.querySelector("p") as HTMLElement);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    handleKeydown(root, new KeyboardEvent("keydown", { metaKey: true, code: "KeyE", key: "e" }));
    expect(markdown()).toBe("`word`");
  });

  it("has no ⌘⇧H highlight", () => {
    load("word");
    const range = document.createRange();
    range.selectNodeContents(root.querySelector("p") as HTMLElement);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    const event = new KeyboardEvent("keydown", { metaKey: true, shiftKey: true, code: "KeyH", key: "H" });
    expect(handleKeydown(root, event)).toBe(false);
    expect(markdown()).toBe("word");
  });

  it("leaves the editor's own ⌘B to it", () => {
    load("word");
    const event = new KeyboardEvent("keydown", { metaKey: true, code: "KeyB", key: "b" });
    expect(handleKeydown(root, event)).toBe(false);
  });
});

describe("line shortcuts", () => {
  const space = (text: string) => {
    raw(text);
    caretAfter(text);
    typed(" ");
  };

  it("- [x] makes a ticked task", () => {
    space("- [x] ");
    expect(root.querySelector("li")?.getAttribute("data-checked")).toBe("true");
  });

  it("3. starts a numbered list at 3, and 0. at 0", () => {
    space("3. ");
    expect(root.querySelector("ol")?.getAttribute("start")).toBe("3");
    load("0. zero\n1. one");
    expect(markdown()).toBe("0. zero\n1. one");
  });

  it("leaves the caret on the line a heading was made of, not in an empty item elsewhere", () => {
    load("- \n\nIntro");
    root.insertAdjacentHTML("beforeend", "<p>## </p>");
    caretAfter("## ");
    typed(" ");
    const at = window.getSelection()!.getRangeAt(0).startContainer;
    expect((at instanceof Element ? at : at.parentElement)?.closest("li")).toBeNull();
  });
});

describe("a list's attribute list", () => {
  it("stays with the list, not a level Tab makes or a part a toggle splits off", () => {
    load("- a\n- b\n- c\n{.cols}");
    caretAfter("b");
    handleKeydown(root, new KeyboardEvent("keydown", { key: "Tab" }));
    expect(markdown()).toBe("- a\n  - b\n- c\n{.cols}");
    load("- a\n- b\n- c\n{.cols}");
    caretAfter("b");
    toggleList(root, "bullet");
    expect(markdown()).toBe("- a\n\nb\n\n- c\n{.cols}");
    load("{.cols}\n- a\n- b\n- c");
    caretAfter("b");
    toggleList(root, "bullet");
    expect(markdown()).toBe("{.cols}\n- a\n\nb\n\n- c");
  });
});

describe("Backspace under a photo", () => {
  it("takes the photo and leaves its caption a line of its own", () => {
    load("Intro\n\n![a](/a.jpg)\n*A caption*");
    const range = document.createRange();
    range.setStart(root.querySelector("p[data-join] em")!.firstChild!, 0);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    expect(handleKeydown(root, new KeyboardEvent("keydown", { key: "Backspace" }))).toBe(true);
    expect(markdown()).toBe("Intro\n\n*A caption*");
  });
});

describe("Tab in lists", () => {
  const tab = (shiftKey = false) => handleKeydown(root, new KeyboardEvent("keydown", { key: "Tab", shiftKey }));

  it("nests an item under the one above and lifts it back out", () => {
    load("- a\n- b\n- c");
    caretAfter("b");
    tab();
    expect(markdown()).toBe("- a\n  - b\n- c");
    tab(true);
    expect(markdown()).toBe("- a\n- b\n- c");
  });

  it("lifting an item takes the ones after it along, under it", () => {
    load("- a\n  - b\n  - c");
    caretAfter("b");
    tab(true);
    expect(markdown()).toBe("- a\n- b\n  - c");
  });
});

describe("toolbar commands", () => {
  it("highlight comes off only the selected part", () => {
    load("one <mark>two three</mark>");
    selectText("three");
    toggleInline(root, "mark");
    expect(markdown()).toBe("one <mark>two </mark>three");
  });

  it("highlight with nothing selected takes the word, and spans every block selected", () => {
    load("alpha beta\n\ngamma");
    caretAfter("be");
    toggleInline(root, "mark");
    expect(markdown()).toBe("alpha <mark>beta</mark>\n\ngamma");
    const range = document.createRange();
    range.setStart(root.querySelector("p")!.firstChild!, 0);
    range.setEnd(root.querySelectorAll("p")[1].firstChild!, 5);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    toggleInline(root, "code");
    expect(markdown()).toBe("`alpha `<mark>`beta`</mark>\n\n`gamma`");
  });

  it("marking the word under a bare caret leaves the caret where it was, so typing never replaces the word", () => {
    const caret = () => {
      const selection = window.getSelection()!;
      const before = document.createRange();
      before.setStart(root.querySelector("p")!, 0);
      before.setEnd(selection.focusNode!, selection.focusOffset);
      return [selection.isCollapsed, before.toString()];
    };
    load("alpha beta gamma");
    caretAfter("be");
    toggleInline(root, "mark");
    expect(markdown()).toBe("alpha <mark>beta</mark> gamma");
    expect(caret()).toEqual([true, "alpha be"]);
    toggleInline(root, "mark");
    expect(markdown()).toBe("alpha beta gamma");
    expect(caret()).toEqual([true, "alpha be"]);
    load("<mark>alpha beta gamma</mark>");
    caretAfter("be");
    toggleInline(root, "mark");
    expect(markdown()).toBe("<mark>alpha </mark>beta<mark> gamma</mark>");
    expect(caret()).toEqual([true, "alpha be"]);
  });

  it("a list switches kind as a whole, and comes off as paragraphs", () => {
    load("- a\n- b");
    caretAfter("a");
    toggleList(root, "ordered");
    expect(markdown()).toBe("1. a\n2. b");
    toggleList(root, "task");
    expect(markdown()).toBe("- [ ] a\n- [ ] b");
    toggleList(root, "task");
    expect(markdown()).toBe("a\n\n- [ ] b");
  });

  it("a list made from a typed line keeps the caret where it was", () => {
    raw("one");
    caretAfter("one");
    toggleList(root, "bullet");
    const range = window.getSelection()!.getRangeAt(0);
    expect([range.startContainer.nodeValue, range.startOffset]).toEqual(["one", 3]);
  });

  it("a file path made from plain text is a file path, and a second press takes it off", () => {
    load("alpha beta gamma");
    selectText("beta");
    toggleFilepath(root);
    expect(markdown()).toBe("alpha `beta`{.path} gamma");
    toggleFilepath(root);
    expect(markdown()).toBe("alpha beta gamma");
  });

  it("a file path at a bare caret takes the whole path round it", () => {
    load("open src/main.ts now");
    caretAfter("src/ma");
    toggleFilepath(root);
    expect(markdown()).toBe("open `src/main.ts`{.path} now");
  });

  it("a code block comes off as one paragraph, a line break per line", () => {
    load("```\nl1\nl2\n```");
    caretAfter("l1");
    toggleCodeBlock(root);
    expect(markdown()).toBe("l1\nl2");
  });
});

describe("Enter in a paragraph", () => {
  const enter = () => handleKeydown(root, new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));

  it("breaks the line once, and a second Enter makes a paragraph a quote takes alone", () => {
    load("one two");
    caretAfter("one ");
    enter();
    expect(root.querySelectorAll("p")).toHaveLength(1);
    enter();
    expect([...root.querySelectorAll("p")].map((p) => p.innerHTML)).toEqual(["one", "two"]);
    togglePlainQuote(root);
    expect(markdown()).toBe("one\n\n> two");
  });

  it("leaves no line break behind at the end, nor bold in the new paragraph", () => {
    load("keep **bold**");
    caretAfter("bold");
    enter();
    enter();
    expect([...root.querySelectorAll("p")].map((p) => p.innerHTML)).toEqual(["keep <strong>bold</strong>", "<br>"]);
  });

  it("turns the line break before the caret into the paragraph break, then adds a paragraph above", () => {
    load("a  \nb  \nc");
    caretAfter("b");
    window.getSelection()!.getRangeAt(0).setStartBefore(root.querySelector("p")!.lastChild!);
    enter();
    expect([...root.querySelectorAll("p")].map((p) => p.innerHTML)).toEqual(["a<br>b", "c"]);
    enter();
    expect([...root.querySelectorAll("p")].map((p) => p.innerHTML)).toEqual(["a<br>b", "<br>", "c"]);
  });
});

describe("Enter in a code block", () => {
  const enter = () => handleKeydown(root, new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));

  it("breaks the line inside the block rather than splitting it in two", () => {
    load("```js\nab\n```");
    caretAfter("a");
    expect(enter()).toBe(true);
    expect(markdown()).toBe("```js\na\nb\n```");
    expect(root.querySelectorAll("pre")).toHaveLength(1);
  });

  it("leaves the block on an empty last line", () => {
    load("```js\nab\n```");
    caretAfter("ab");
    enter();
    expect(root.querySelectorAll("pre")).toHaveLength(1);
    enter();
    expect(markdown()).toBe("```js\nab\n```");
    expect(window.getSelection()!.getRangeAt(0).startContainer.parentElement?.closest("pre")).toBeNull();
  });
});

describe("embeds from a link", () => {
  it("knows audio and video files, and a YouTube id only at its length", () => {
    expect(embedFromUrl("https://example.com/a.mp3")).toEqual({ platform: "audio", id: "https://example.com/a.mp3" });
    expect(embedFromUrl("/assets/media/clip.mp4")).toEqual({ platform: "video", id: "/assets/media/clip.mp4" });
    expect(embedFromUrl("https://youtu.be/dQw4w9WgXcQ")).toEqual({ platform: "youtube", id: "dQw4w9WgXcQ" });
    expect(embedFromUrl("https://www.bilibili.com/video/BV1xx411c7mD")).toBeNull();
    expect(embedFromUrl("abcdefg")).toBeNull();
  });

  it("knows HLS streams and Dropbox videos, and plays a Dropbox one from the file itself", () => {
    expect(embedFromUrl("https://cdn.example/live/index.m3u8")).toEqual({ platform: "video", id: "https://cdn.example/live/index.m3u8" });
    const shared = "https://www.dropbox.com/scl/fi/x1/clip.MOV?rlkey=k&st=s&dl=0";
    expect(embedFromUrl(shared)).toEqual({ platform: "video", id: shared });
    expect(playableUrl(shared)).toBe("https://dl.dropboxusercontent.com/scl/fi/x1/clip.MOV?rlkey=k&st=s");
    expect(playableUrl("https://media.example/video/a.mp4")).toBe("https://media.example/video/a.mp4");
    expect(embedFromUrl("https://vimeo.com/76979871")).toBeNull();
  });

  it("takes a video site's link without its https://, and no bare word as a player", () => {
    expect(embedFromUrl("youtu.be/dQw4w9WgXcQ?si=abc")).toEqual({ platform: "youtube", id: "dQw4w9WgXcQ" });
    expect(embedFromUrl("www.youtube.com/watch?v=dQw4w9WgXcQ&t=10s")).toEqual({ platform: "video", id: "https://youtu.be/dQw4w9WgXcQ?t=10" });
    expect(embedFromUrl("https://www.youtube.com/shorts/dQw4w9WgXcQ")).toEqual({ platform: "video", id: "https://www.youtube.com/shorts/dQw4w9WgXcQ" });
    expect(embedFromUrl("youtube-nocookie.com/embed/dQw4w9WgXcQ?start=90")).toEqual({ platform: "video", id: "https://youtu.be/dQw4w9WgXcQ?t=90" });
    expect(embedFromUrl("www.dropbox.com/scl/fi/x1/clip.mp4?rlkey=k&dl=0")).toEqual({ platform: "video", id: "https://www.dropbox.com/scl/fi/x1/clip.mp4?rlkey=k&dl=0" });
    expect(isPlayerLink("youtu.be/dQw4w9WgXcQ")).toBe(true);
    expect(isPlayerLink("hello-world")).toBe(false);
    expect(isPlayerLink("see youtu.be/dQw4w9WgXcQ")).toBe(false);
  });

  it("makes no Spotify player, which the blog no longer draws", () => {
    expect(embedFromUrl("https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC")).toBeNull();
  });
});

describe("a heading merged into a paragraph", () => {
  it("leaves no span styled as the heading, and the caret where it was", () => {
    root.innerHTML = '<p>Some text<span style="font-size: 1.28em; letter-spacing: -0.02em; font-weight: 600;">Head</span></p>';
    caretAfter("Some text");
    handleInput(root, new InputEvent("input", { inputType: "deleteContentBackward" }));
    expect(root.innerHTML).toBe("<p>Some textHead</p>");
    expect(window.getSelection()?.getRangeAt(0).startOffset).toBe("Some text".length);
    expect(markdown()).toBe("Some textHead");
  });
});

describe("a player's attributes after its address", () => {
  it("writes the ones given, quoted, and reads them back", () => {
    const extra = embedExtra({ poster: 'https://m.example/a "b".webp', width: 1920, height: null, title: "" });
    expect(extra).toBe(' poster="https://m.example/a &quot;b&quot;.webp" width="1920"');
    expect(embedField(extra, "poster")).toBe('https://m.example/a "b".webp');
    expect(embedField(extra, "width")).toBe("1920");
    expect(embedField(extra, "height")).toBeNull();
  });

  it("writes only attributes after a player's address, never markup a paste or a peer brought in", () => {
    expect(embedTag("video", "https://x/a.mp4", ' poster="p.webp" loop')).toBe('<EmbedVideo src="https://x/a.mp4" poster="p.webp" loop />');
    expect(embedTag("video", "https://x/a.mp4", ' /><script>alert(1)</script><i ')).toBe('<EmbedVideo src="https://x/a.mp4" />');
    expect(embedTag("video", "https://x/a.mp4", ' title="a/><script>x</script>"')).toBe('<EmbedVideo src="https://x/a.mp4" />');
    expect(embedExtra({ title: "<b>A</b> & B" })).toBe(' title="&lt;b&gt;A&lt;/b&gt; &amp; B"');
  });

  it("puts a replaced video's still and shape in, keeping its caption and switches as written", () => {
    const extra = ` title='A "clip"' poster="old.webp" loop width="640"`;
    expect(mergeExtra(extra, { poster: "new.webp", width: 1920, height: 1080 })).toBe(` title='A "clip"' loop poster="new.webp" width="1920" height="1080"`);
    expect(mergeExtra(extra, { poster: null, width: null, height: null })).toBe(` title='A "clip"' loop`);
  });

  it("keeps a replaced video's size when the new one was not measured, and drops its old still", () => {
    const extra = ` poster="old.webp" width="640" height="360"`;
    expect(embedExtra(videoFields("new.webp", 1920, 1080))).toBe(` poster="new.webp" width="1920" height="1080"`);
    expect(embedExtra(videoFields(null, 0, 0))).toBe("");
    expect(mergeExtra(extra, videoFields(null, 0, 0))).toBe(` width="640" height="360"`);
    expect(mergeExtra(extra, videoFields("new.webp", 1080, 1920))).toBe(` poster="new.webp" width="1080" height="1920"`);
  });
});
