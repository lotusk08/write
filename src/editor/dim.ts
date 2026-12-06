// Sentence focus: everything in the post fades except the sentence the caret
// sits in. The lit sentence is a CSS custom highlight, so the editor's DOM
// (and the shared Yjs document behind it) is never touched.

export const SENTENCE_HIGHLIGHT = "write-sentence";

const BLOCKS = "p, li, h1, h2, h3, h4, h5, h6, pre, td, th, dt, dd, figcaption, summary";
const WHOLE = "pre";

export const canDim = (): boolean =>
  typeof Highlight === "function" && typeof CSS !== "undefined" && "highlights" in CSS && "Segmenter" in Intl;

function textNodes(block: Element): Text[] {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest(BLOCKS) === block) {
      nodes.push(node as Text);
    }
  }
  return nodes;
}

function caretOffset(block: Element, nodes: Text[], node: Node, offset: number): number {
  const before = document.createRange();
  before.setStart(block, 0);
  before.setEnd(node, offset);
  let total = 0;
  for (const text of nodes) {
    if (text === node) {
      return total + offset;
    }
    if (before.intersectsNode(text)) {
      total += text.length;
    }
  }
  return total;
}

function pointAt(nodes: Text[], offset: number, end: boolean): [Text, number] {
  let total = 0;
  for (const text of nodes) {
    const next = total + text.length;
    if (offset < next || (end && offset === next)) {
      return [text, offset - total];
    }
    total = next;
  }
  const last = nodes[nodes.length - 1]!;
  return [last, last.length];
}

/** The range of the sentence holding the given caret point, or null. */
export function sentenceAt(root: HTMLElement, node: Node, offset: number, lang: string): Range | null {
  const start = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  const block = start?.closest(BLOCKS);
  if (!block || !root.contains(block)) {
    return null;
  }
  const nodes = textNodes(block);
  if (!nodes.length) {
    return null;
  }
  const range = document.createRange();
  if (block.matches(WHOLE)) {
    range.setStart(nodes[0]!, 0);
    range.setEnd(nodes[nodes.length - 1]!, nodes[nodes.length - 1]!.length);
    return range;
  }
  const text = nodes.map((each) => each.data).join("");
  const at = caretOffset(block, nodes, node, offset);
  let from = 0;
  let to = text.length;
  for (const segment of new Intl.Segmenter(lang || undefined, { granularity: "sentence" }).segment(text)) {
    const end = segment.index + segment.segment.length;
    if (at < end || end === text.length) {
      from = segment.index;
      to = segment.index + segment.segment.trimEnd().length;
      break;
    }
  }
  if (to <= from) {
    return null;
  }
  range.setStart(...pointAt(nodes, from, false));
  range.setEnd(...pointAt(nodes, to, true));
  return range;
}

/**
 * Keeps the caret's sentence lit while `on()` is true. The state lives as
 * data attributes on `host`, a wrapper outside the editable root: the editor
 * library owns the root's class list and may rewrite it. Returns a refresh
 * function and a stop function.
 */
export function sentenceFocus(root: HTMLElement, host: HTMLElement, on: () => boolean, lang: () => string) {
  let frame = 0;
  let litNode: Node | null = null;
  let litOffset = -1;
  const clear = () => {
    if (canDim()) {
      CSS.highlights.delete(SENTENCE_HIGHLIGHT);
    }
    delete host.dataset.dim;
    delete host.dataset.tick;
    litNode = null;
    litOffset = -1;
  };
  // Safari does not repaint the text a highlight leaves, so the old sentence
  // stays dark. Nudging the dimmed colour by an invisible step whenever the
  // lit sentence moves makes it repaint the whole post. That restyles every
  // block, so it happens only when the sentence's start moves, not on each
  // keystroke within it.
  const repaint = (range: Range | null) => {
    const node = range?.startContainer ?? null;
    const offset = range?.startOffset ?? -1;
    if (node !== litNode || offset !== litOffset) {
      litNode = node;
      litOffset = offset;
      host.toggleAttribute("data-tick");
    }
  };
  const update = () => {
    frame = 0;
    if (!on() || !canDim()) {
      clear();
      return;
    }
    const selection = window.getSelection();
    const node = selection?.focusNode;
    if (!node || !root.contains(node)) {
      return; // the caret is elsewhere (the menu, a dialog): keep the last sentence lit
    }
    host.dataset.dim = "";
    const range = sentenceAt(root, node, selection.focusOffset, lang());
    if (range) {
      CSS.highlights.set(SENTENCE_HIGHLIGHT, new Highlight(range));
    } else {
      CSS.highlights.delete(SENTENCE_HIGHLIGHT);
    }
    repaint(range);
  };
  const refresh = () => {
    if (!frame) {
      frame = window.requestAnimationFrame(update);
    }
  };
  // Edits that arrive without a local input event (a collaborator's typing,
  // a reloaded document) can collapse the lit range; re-find the sentence.
  const changes = new MutationObserver(refresh);
  changes.observe(root, { childList: true, subtree: true, characterData: true });
  document.addEventListener("selectionchange", refresh);
  refresh();
  return {
    refresh,
    stop() {
      window.cancelAnimationFrame(frame);
      changes.disconnect();
      document.removeEventListener("selectionchange", refresh);
      clear();
    },
  };
}
