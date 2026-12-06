import { imageStore, LOCAL_PREFIX, storeImageFile } from "../lib/db.ts";
import { type Embed, embedField, embedUrl, mergeExtra, type NoteType, playableUrl, youtubeOf } from "./blog.ts";
import { docToHtml } from "./bridge.ts";
import type { JSONContent } from "./doc.ts";

const TEXTBLOCK = "p, h1, h2, h3, h4, h5, h6, pre, li, td, th, [data-collapsible-summary]";

const FLOW = "blockquote, [data-collapsible-content], li, td, th";

const selectedFigures = new WeakMap<HTMLElement, HTMLElement>();

export function notify(root: HTMLElement): void {
  root.dispatchEvent(new InputEvent("input", { bubbles: true }));
}

function elementOf(node: Node | null): Element | null {
  return node ? (node.nodeType === 1 ? (node as Element) : node.parentElement) : null;
}

export function selectionIn(root: HTMLElement): Range | null {
  const selection = window.getSelection();
  if (!selection?.rangeCount) {
    return null;
  }
  const range = selection.getRangeAt(0);
  return root.contains(range.commonAncestorContainer) ? range : null;
}

function anchor(root: HTMLElement): Element | null {
  const range = selectionIn(root);
  return range ? elementOf(range.startContainer) : null;
}

function closestIn(root: HTMLElement, from: Element | null, selector: string): HTMLElement | null {
  const found = from?.closest<HTMLElement>(selector) ?? null;
  return found && found !== root && root.contains(found) ? found : null;
}

export function currentTextblock(root: HTMLElement): HTMLElement | null {
  return closestIn(root, anchor(root), TEXTBLOCK);
}

function flowBlock(root: HTMLElement): HTMLElement | null {
  let node = anchor(root);
  while (node && node !== root) {
    const parent = node.parentElement;
    if (parent === root || (parent && parent.matches(FLOW) && root.contains(parent))) {
      return node as HTMLElement;
    }
    node = parent;
  }
  return null;
}

export function placeCaret(node: Node, atEnd = true): void {
  const range = document.createRange();
  range.selectNodeContents(node);
  const last = node.lastChild;
  if (atEnd && last?.nodeName === "BR") {
    range.setEndBefore(last);
  }
  range.collapse(!atEnd);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function fragmentOf(html: string): DocumentFragment {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content;
}

function emptyParagraph(): HTMLParagraphElement {
  const paragraph = document.createElement("p");
  paragraph.append(document.createElement("br"));
  return paragraph;
}

function isEmptyParagraph(node: Element | null): boolean {
  return node?.tagName === "P" && !node.textContent?.trim() && !node.querySelector("img, sup");
}

function unwrap(element: Element): void {
  element.replaceWith(...element.childNodes);
}

export function continueAfter(node: Element, fresh = false): void {
  let next = node.nextElementSibling;
  if (next?.tagName !== "P" || (fresh && !isEmptyParagraph(next))) {
    next = emptyParagraph();
    node.after(next);
  }
  placeCaret(next, false);
}

export function selectFigure(root: HTMLElement, figure: HTMLElement | null): void {
  const previous = selectedFigures.get(root);
  previous?.classList.remove("is-selected");
  previous?.removeAttribute("tabindex");
  if (figure) {
    figure.classList.add("is-selected");
    selectedFigures.set(root, figure);
    figure.tabIndex = -1;
  } else {
    selectedFigures.delete(root);
  }
}

export function selectedFigure(root: HTMLElement): HTMLElement | null {
  const figure = selectedFigures.get(root) ?? null;
  return figure && root.contains(figure) ? figure : null;
}

function wordAround(range: Range, word = /[\p{L}\p{N}_'’-]/u): Range | null {
  const node = range.startContainer;
  if (node.nodeType !== 3) {
    return null;
  }
  const text = (node as Text).data;
  let start = range.startOffset;
  let end = start;
  while (start > 0 && word.test(text[start - 1])) {
    start -= 1;
  }
  while (end < text.length && word.test(text[end])) {
    end += 1;
  }
  if (start === end) {
    return null;
  }
  const around = document.createRange();
  around.setStart(node, start);
  around.setEnd(node, end);
  return around;
}

function blockRanges(root: HTMLElement, range: Range): Range[] {
  const blocks = [...root.querySelectorAll<HTMLElement>(TEXTBLOCK)].filter(
    (block) => range.intersectsNode(block) && !block.querySelector(TEXTBLOCK) && !block.closest("pre, figure, [data-transient]"),
  );
  return blocks.flatMap((block) => {
    const part = document.createRange();
    part.selectNodeContents(block);
    if (block.contains(range.startContainer)) {
      part.setStart(range.startContainer, range.startOffset);
    }
    if (block.contains(range.endContainer)) {
      part.setEnd(range.endContainer, range.endOffset);
    }
    return part.toString() ? [part] : [];
  });
}

function liftPart(mark: HTMLElement, range: Range): void {
  const before = document.createRange();
  before.setStart(mark, 0);
  before.setEnd(range.startContainer, range.startOffset);
  const after = document.createRange();
  after.setStart(range.endContainer, range.endOffset);
  after.setEnd(mark, mark.childNodes.length);
  // The later piece first: cutting the earlier one splits the shared text node
  // and would shift the later piece's offsets.
  for (const [part, place] of [
    [after, "after"],
    [before, "before"],
  ] as const) {
    if (mark.contains(part.startContainer) && mark.contains(part.endContainer) && part.toString()) {
      const piece = mark.cloneNode(false) as HTMLElement;
      piece.append(part.extractContents());
      mark[place](piece);
    }
  }
  unwrap(mark);
}

// After marking the word around a bare caret, put the caret back where it was:
// leaving the word selected would let the next key replace it. Marks move and
// split text nodes but never change the block's text, so a character offset
// into the block survives them.
function textOffsetIn(block: Node, node: Node, offset: number): number {
  const before = document.createRange();
  before.setStart(block, 0);
  before.setEnd(node, offset);
  return before.toString().length;
}

function caretInto(element: Node, offset: number): void {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let left = offset;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (left <= node.length) {
      const caret = document.createRange();
      caret.setStart(node, left);
      caret.collapse(true);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(caret);
      return;
    }
    left -= node.length;
  }
}

export function toggleInline(root: HTMLElement, tag: string): boolean {
  const selected = selectionIn(root);
  const range = selected?.collapsed ? wordAround(selected) ?? selected : selected;
  if (!range) {
    return false;
  }
  const block = selected?.collapsed && range !== selected ? currentTextblock(root) : null;
  const caret = block ? { block, at: textOffsetIn(block, selected!.startContainer, selected!.startOffset) } : null;
  const existing = closestIn(root, elementOf(range.startContainer), tag);
  const whole = document.createRange();
  if (existing) {
    whole.selectNode(existing);
  }
  if (existing && range.compareBoundaryPoints(Range.END_TO_END, whole) <= 0) {
    if (range.collapsed || range.toString() === existing.textContent) {
      unwrap(existing);
    } else {
      const inside = range.cloneRange();
      if (!existing.contains(inside.endContainer)) {
        inside.setEnd(existing, existing.childNodes.length);
      }
      liftPart(existing, inside);
    }
    if (caret) {
      caretInto(caret.block, caret.at);
    }
    notify(root);
    return true;
  }
  const parts = range.collapsed ? [] : blockRanges(root, range);
  if (!parts.length) {
    return false;
  }
  const made = parts.map((part) => {
    const element = document.createElement(tag);
    element.append(part.extractContents());
    element.querySelectorAll(tag).forEach(unwrap);
    part.insertNode(element);
    return element;
  });
  if (caret) {
    caretInto(caret.block, caret.at);
  } else {
    const marked = document.createRange();
    marked.setStartBefore(made[0]);
    marked.setEndAfter(made[made.length - 1]);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(marked);
  }
  notify(root);
  return true;
}

export function toggleFilepath(root: HTMLElement): boolean {
  const range = selectionIn(root);
  const code = closestIn(root, anchor(root), "code") ?? (range && codeCovering(root, range));
  if (code && !code.closest("pre")) {
    if (code.classList.contains("filepath")) {
      unwrap(code);
    } else {
      code.classList.add("filepath");
    }
    notify(root);
    return true;
  }
  const path = range?.collapsed ? wordAround(range, /\S/u) : null;
  if (path) {
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(path);
  }
  if (!toggleInline(root, "code")) {
    return false;
  }
  const made = selectionIn(root);
  for (const element of root.querySelectorAll("code")) {
    if (made?.intersectsNode(element) && !element.closest("pre")) {
      element.classList.add("filepath");
    }
  }
  notify(root);
  return true;
}

function codeCovering(root: HTMLElement, range: Range): HTMLElement | null {
  if (range.collapsed) {
    return null;
  }
  const covered = [...root.querySelectorAll<HTMLElement>("code")].filter((code) => range.intersectsNode(code));
  return covered.length === 1 && covered[0].textContent === range.toString() ? covered[0] : null;
}

export function quoteAt(root: HTMLElement): HTMLElement | null {
  return closestIn(root, selectedFigure(root) ?? anchor(root), "blockquote");
}

export function togglePlainQuote(root: HTMLElement): boolean {
  const quote = quoteAt(root);
  if (quote) {
    unwrap(quote);
  } else if (!wrapInQuote(root)) {
    return false;
  }
  notify(root);
  return true;
}

function wrapInQuote(root: HTMLElement): HTMLElement | null {
  const block = flowBlock(root);
  if (!block) {
    return null;
  }
  const quote = document.createElement("blockquote");
  block.replaceWith(quote);
  quote.append(block);
  placeCaret(block);
  return quote;
}

export function setNote(root: HTMLElement, note: NoteType): boolean {
  const quote = quoteAt(root) ?? wrapInQuote(root);
  if (!quote) {
    return false;
  }
  if (quote.getAttribute("data-note") === note) {
    unwrap(quote);
  } else {
    quote.setAttribute("data-note", note);
  }
  notify(root);
  return true;
}

export function collapsibleAt(root: HTMLElement): HTMLElement | null {
  return closestIn(root, anchor(root), "[data-collapsible]");
}

export function setCollapsible(root: HTMLElement): boolean {
  const block = currentTextblock(root);
  const parent = block?.parentElement;
  if (!block || !parent || !/^(P|H[1-6])$/.test(block.tagName) || !(parent === root || parent.matches(FLOW))) {
    return false;
  }
  const text = block.textContent?.trim() ?? "";
  const section = fragmentOf(
    docToHtml({
      type: "doc",
      content: [
        {
          type: "collapsible",
          attrs: { open: true },
          content: [
            { type: "collapsibleSummary", content: text ? [{ type: "text", text }] : [] },
            { type: "collapsibleContent", content: [{ type: "paragraph" }] },
          ],
        },
      ],
    }),
  ).firstElementChild as HTMLElement;
  block.replaceWith(section);
  const summary = section.querySelector("[data-collapsible-summary]");
  if (summary) {
    placeCaret(summary);
  }
  notify(root);
  return true;
}

export function unsetCollapsible(root: HTMLElement): boolean {
  const section = collapsibleAt(root);
  if (!section) {
    return false;
  }
  const summary = section.querySelector(":scope > [data-collapsible-summary]");
  const body = section.querySelector(":scope > [data-collapsible-content]");
  const out: Node[] = [];
  if (summary?.textContent?.trim()) {
    const paragraph = document.createElement("p");
    paragraph.append(...summary.childNodes);
    out.push(paragraph);
  }
  out.push(...(body ? [...body.childNodes] : [emptyParagraph()]));
  section.replaceWith(...out);
  const first = out.find((node): node is Element => node.nodeType === 1);
  if (first) {
    placeCaret(first);
  }
  notify(root);
  return true;
}

export function toggleSection(section: HTMLElement): void {
  section.setAttribute("data-open", section.getAttribute("data-open") === "false" ? "true" : "false");
}

export function setAllCollapsibles(root: HTMLElement, open: boolean): void {
  let changed = false;
  for (const section of root.querySelectorAll("[data-collapsible]")) {
    const next = open ? "true" : "false";
    if (section.getAttribute("data-open") !== next) {
      section.setAttribute("data-open", next);
      changed = true;
    }
  }
  if (changed) {
    notify(root);
  }
}

interface Place {
  figure: HTMLElement | null;
  block: HTMLElement | null;
}

function placeOf(root: HTMLElement): Place {
  const figure = selectedFigure(root);
  return { figure, block: figure ? null : flowBlock(root) };
}

function holds(block: Element, next: Element | null): boolean {
  return Boolean(next?.hasAttribute("data-join")) && !(block.matches("[data-image], [data-gallery]") && next?.getAttribute("data-join") === "player");
}

function insertBlocks(root: HTMLElement, html: string, place: Place = placeOf(root), follow = true): boolean {
  const fragment = fragmentOf(html);
  const inserted = [...fragment.children];
  const last = inserted[inserted.length - 1];
  if (!last) {
    return false;
  }
  const figure = place.figure && root.contains(place.figure) ? place.figure : null;
  const gallery = figure?.closest("[data-gallery]");
  if (figure && gallery && inserted.every((node) => node.hasAttribute("data-image"))) {
    figure.after(fragment);
    if (follow) {
      continueAfter(gallery);
      selectFigure(root, last as HTMLElement);
    }
    notify(root);
    return true;
  }
  let after: Element | null = gallery ?? figure;
  while (after && holds(after, after.nextElementSibling)) {
    after = after.nextElementSibling;
  }
  const block = after ?? (place.block && root.contains(place.block) ? place.block : flowBlock(root));
  const caretIn = Boolean(block?.contains(selectionIn(root)?.startContainer ?? null));
  if (!block) {
    root.append(fragment);
  } else if (!after && isEmptyParagraph(block) && (follow || !caretIn)) {
    block.replaceWith(fragment);
  } else {
    block.after(fragment);
  }
  if (follow) {
    selectFigure(root, null);
    continueAfter(last);
  }
  notify(root);
  return true;
}

function caretSpot(root: HTMLElement): [Node, number] | null {
  const range = selectionIn(root);
  return range ? [range.startContainer, range.startOffset] : null;
}

export async function insertImages(
  root: HTMLElement,
  files: File[],
  stillHere: () => boolean,
  spot: DropSpot | null = null,
): Promise<void> {
  if (!files.length) {
    return;
  }
  const place = placeOf(root);
  const spotAt = caretSpot(root);
  let edited = false;
  const onInput = () => (edited = true);
  root.addEventListener("input", onInput);
  let stored: Awaited<ReturnType<typeof storeImageFile>>[];
  try {
    stored = await Promise.all(files.map((file) => storeImageFile(file)));
  } finally {
    root.removeEventListener("input", onInput);
  }
  if (!stillHere()) {
    await Promise.all(stored.map((image) => imageStore.remove(image.id)));
    window.alert("Not added: the draft changed while the photo was being stored. Add it again.");
    return;
  }
  const now = caretSpot(root);
  const still = !edited && now?.[0] === spotAt?.[0] && now?.[1] === spotAt?.[1];
  const images: JSONContent[] = stored.map((image) => ({
    type: "image",
    attrs: { src: `${LOCAL_PREFIX}${image.id}`, alt: "", title: null },
  }));
  if (spot && root.contains(spot.ref)) {
    const html = docToHtml({ type: "doc", content: spot.kind === "photo" || images.length < 2 ? images : [{ type: "gallery", content: images }] });
    putAt(root, [...fragmentOf(html).children] as HTMLElement[], spot);
    return;
  }
  const inGallery = Boolean(place.figure?.closest("[data-gallery]"));
  const content = images.length > 1 && !inGallery ? [{ type: "gallery", content: images }] : images;
  insertBlocks(root, docToHtml({ type: "doc", content }), place, still);
}

export function insertDoc(root: HTMLElement, doc: JSONContent): boolean {
  const range = selectionIn(root);
  if (range && !range.collapsed && !selectedFigure(root)) {
    range.deleteContents();
  }
  return insertBlocks(root, docToHtml(doc));
}

export function insertEmbed(root: HTMLElement, embed: Embed): boolean {
  const inserted = insertBlocks(root, docToHtml({ type: "doc", content: [{ type: "embed", attrs: { ...embed } }] }));
  if (inserted && embed.platform === "video" && !embedField(embed.extra, "width")) {
    measureVideo(root, embed.id);
  }
  return inserted;
}

const MEASURE_WAIT_MS = 15_000;

function measureVideo(root: HTMLElement, id: string): void {
  const src = embedUrl("video", id);
  if (!src || /\.m3u8(?:[?#]|$)/i.test(src) || youtubeOf(src)) {
    return;
  }
  const probe = document.createElement("video");
  const done = () => {
    window.clearTimeout(timer);
    probe.removeAttribute("src");
    probe.load();
  };
  const timer = window.setTimeout(done, MEASURE_WAIT_MS);
  probe.muted = true;
  probe.preload = "metadata";
  probe.onerror = done;
  probe.onloadedmetadata = () => {
    const { videoWidth: width, videoHeight: height } = probe;
    done();
    if (!width || !height) {
      return;
    }
    const blocks = [...root.querySelectorAll<HTMLElement>("[data-embed][data-platform='video']")].filter(
      (block) => block.getAttribute("data-id") === id && !embedField(block.getAttribute("data-extra") ?? "", "width"),
    );
    for (const block of blocks) {
      block.setAttribute("data-extra", mergeExtra(block.getAttribute("data-extra") ?? "", { width, height }));
    }
    if (blocks.length) {
      notify(root);
    }
  };
  probe.src = playableUrl(src);
}

export function replaceEmbed(root: HTMLElement, block: HTMLElement, embed: Embed): boolean {
  if (!root.contains(block) || !block.hasAttribute("data-embed")) {
    return false;
  }
  block.setAttribute("data-platform", embed.platform);
  block.setAttribute("data-id", embed.id);
  if (embed.extra) {
    block.setAttribute("data-extra", embed.extra);
  } else {
    block.removeAttribute("data-extra");
  }
  notify(root);
  return true;
}

export function embedLater(root: HTMLElement, spot: DropSpot | null = null): (embed: Embed) => void {
  const place = placeOf(root);
  const at: DropSpot | null = spot?.kind === "photo" ? { kind: "block", ref: spot.ref.closest<HTMLElement>("[data-gallery]") ?? spot.ref, side: spot.side } : spot;
  return (embed) => {
    const html = docToHtml({ type: "doc", content: [{ type: "embed", attrs: { ...embed } }] });
    if (at && root.contains(at.ref)) {
      let ref = at.ref;
      const joined = ref.hasAttribute("data-join");
      while ((at.side === "after" || joined) && holds(ref, ref.nextElementSibling)) {
        ref = ref.nextElementSibling as HTMLElement;
      }
      putAt(root, [...fragmentOf(html).children] as HTMLElement[], { ...at, ref, side: joined ? "after" : at.side });
    } else {
      insertBlocks(root, html, place, false);
    }
  };
}

export function imageRun(root: HTMLElement): HTMLElement[] {
  const figure = selectedFigure(root);
  if (!figure || figure.closest("[data-gallery]")) {
    return [];
  }
  const run = [figure];
  for (let node = figure.previousElementSibling; node?.hasAttribute("data-image"); node = node.previousElementSibling) {
    run.unshift(node as HTMLElement);
  }
  for (let node = figure.nextElementSibling; node?.hasAttribute("data-image"); node = node.nextElementSibling) {
    run.push(node as HTMLElement);
  }
  return run;
}

export function galleryAt(root: HTMLElement): HTMLElement | null {
  return closestIn(root, selectedFigure(root) ?? anchor(root), "[data-gallery]");
}

function plainImage(figure: HTMLElement): HTMLElement {
  for (const name of ["data-join", "data-same-line", "data-block-ial"]) {
    figure.removeAttribute(name);
  }
  return figure;
}

export function setGallery(root: HTMLElement): boolean {
  const run = imageRun(root);
  if (run.length < 2) {
    return false;
  }
  const gallery = newGallery();
  run[0].before(gallery);
  gallery.querySelector(".editor-gallery-strip")?.append(...run.map(plainImage));
  selectFigure(root, null);
  continueAfter(gallery);
  notify(root);
  return true;
}

export function unsetGallery(root: HTMLElement): boolean {
  const gallery = galleryAt(root);
  if (!gallery) {
    return false;
  }
  const images = [...gallery.querySelectorAll<HTMLElement>("[data-image]")].map(plainImage);
  gallery.replaceWith(...images);
  selectFigure(root, null);
  const last = images[images.length - 1];
  if (last) {
    continueAfter(last);
  }
  notify(root);
  return true;
}

export function leaveGallery(root: HTMLElement): boolean {
  const gallery = selectedFigure(root)?.closest("[data-gallery]");
  if (!gallery) {
    return false;
  }
  selectFigure(root, null);
  root.focus({ preventScroll: true });
  continueAfter(gallery, true);
  notify(root);
  return true;
}

export function moveGalleryPhoto(root: HTMLElement, step: -1 | 1): boolean {
  const figure = selectedFigure(root);
  const other = step < 0 ? figure?.previousElementSibling : figure?.nextElementSibling;
  if (!figure?.closest("[data-gallery]") || !other?.hasAttribute("data-image")) {
    return false;
  }
  other[step < 0 ? "before" : "after"](figure);
  figure.focus({ preventScroll: true });
  figure.scrollIntoView({ block: "nearest", inline: "nearest" });
  notify(root);
  return true;
}

export function removeGalleryPhoto(root: HTMLElement): boolean {
  const figure = selectedFigure(root);
  const gallery = figure?.closest<HTMLElement>("[data-gallery]");
  if (!figure || !gallery) {
    return false;
  }
  const next = (figure.nextElementSibling ?? figure.previousElementSibling) as HTMLElement | null;
  figure.remove();
  const place = settleGallery(gallery);
  if (!place && next) {
    selectFigure(root, next);
    next.focus({ preventScroll: true });
  } else if (place) {
    selectFigure(root, null);
    if (place.matches("[data-image]")) {
      continueAfter(place);
    } else {
      placeCaret(place);
    }
  }
  notify(root);
  return true;
}

export interface DropSpot {
  kind: "photo" | "block";
  ref: HTMLElement;
  side: "before" | "after";
}

function newGallery(): HTMLElement {
  return fragmentOf(docToHtml({ type: "doc", content: [{ type: "gallery", content: [] }] })).firstElementChild as HTMLElement;
}

export function captionOf(figure: HTMLElement): Element | null {
  const next = figure.nextElementSibling;
  return next?.matches("p[data-join]:not([data-join='player'])") ? next : null;
}

export function freeCaption(figure: HTMLElement): void {
  const caption = captionOf(figure);
  caption?.removeAttribute("data-join");
  caption?.removeAttribute("data-same-line");
}

function galleryOf(figure: HTMLElement): HTMLElement {
  const found = figure.closest<HTMLElement>("[data-gallery]");
  if (found) {
    return found;
  }
  const gallery = newGallery();
  freeCaption(figure);
  figure.before(gallery);
  gallery.querySelector(".editor-gallery-strip")?.append(plainImage(figure));
  return gallery;
}

function settleGallery(gallery: HTMLElement | null): HTMLElement | null {
  if (!gallery?.isConnected) {
    return null;
  }
  const left = [...gallery.querySelectorAll<HTMLElement>("[data-image]")];
  if (left.length > 1) {
    return null;
  }
  const place = left[0] ? plainImage(left[0]) : emptyParagraph();
  gallery.replaceWith(place);
  return place;
}

function besidePhoto(spot: DropSpot, photos: HTMLElement[]): void {
  galleryOf(spot.ref);
  spot.ref[spot.side](...photos.map(plainImage));
}

function roomAfter(root: HTMLElement, node: Element): void {
  const top = node.closest("[data-gallery]") ?? node;
  if (top.parentElement === root && !top.nextElementSibling) {
    top.after(emptyParagraph());
  }
}

function putAt(root: HTMLElement, nodes: HTMLElement[], spot: DropSpot): void {
  const last = nodes[nodes.length - 1];
  if (!last) {
    return;
  }
  if (spot.kind === "photo") {
    besidePhoto(spot, nodes);
  } else {
    spot.ref[spot.side](...nodes);
  }
  roomAfter(root, last);
  selectFigure(root, last.matches("[data-image]") ? last : null);
  notify(root);
}

export function moveBlock(root: HTMLElement, dragged: HTMLElement, spot: DropSpot): boolean {
  const photo = dragged.matches("[data-image]");
  if (spot.ref === dragged || dragged.contains(spot.ref) || (spot.kind === "photo" && !photo) || !root.contains(dragged)) {
    return false;
  }
  const from = photo ? dragged.closest<HTMLElement>("[data-gallery]") : null;
  const caption = photo && !from ? captionOf(dragged) : null;
  if (spot.ref === caption) {
    return false;
  }
  if (spot.kind === "photo") {
    freeCaption(dragged);
    besidePhoto(spot, [dragged]);
  } else if (from || !photo) {
    spot.ref[spot.side](photo ? plainImage(dragged) : dragged);
  } else {
    dragged.removeAttribute("data-join");
    spot.ref[spot.side](...(caption ? [dragged, caption] : [dragged]));
  }
  settleGallery(from);
  roomAfter(root, dragged);
  selectFigure(root, photo ? dragged : null);
  if (photo) {
    dragged.focus({ preventScroll: true });
  }
  notify(root);
  return true;
}

export function setImageAlt(root: HTMLElement, figure: HTMLElement, value: string): void {
  const img = figure.querySelector("img");
  if (!img) {
    return;
  }
  img.setAttribute("alt", value.trim());
  notify(root);
}

export function setImageCaption(root: HTMLElement, figure: HTMLElement, value: string): void {
  const img = figure.querySelector("img");
  if (!img) {
    return;
  }
  const caption = value.trim();
  if (caption) {
    img.setAttribute("title", caption);
  } else {
    img.removeAttribute("title");
  }
  notify(root);
}

const STYLED_ITALIC = 'blockquote:is([data-note="author"], [data-note="poem"])';

export function inStyledItalic(root: HTMLElement): boolean {
  const range = selectionIn(root);
  const quote = closestIn(root, anchor(root), STYLED_ITALIC);
  return Boolean(range && quote?.contains(range.endContainer));
}

export function format(root: HTMLElement, command: string): boolean {
  if (!selectionIn(root)) {
    root.focus();
  }
  if (command === "italic" && inStyledItalic(root)) {
    const old = selectionIn(root)!;
    const swapped = new Map<Node, Node>();
    const [start, startOffset, end, endOffset] = [old.startContainer, old.startOffset, old.endContainer, old.endOffset];
    for (const element of closestIn(root, anchor(root), STYLED_ITALIC)?.querySelectorAll("i") ?? []) {
      const em = document.createElement("em");
      em.append(...element.childNodes);
      element.replaceWith(em);
      swapped.set(element, em);
    }
    if (swapped.size) {
      const kept = document.createRange();
      kept.setStart(swapped.get(start) ?? start, startOffset);
      kept.setEnd(swapped.get(end) ?? end, endOffset);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(kept);
    }
    return toggleInline(root, "em");
  }
  const done = document.execCommand(command);
  notify(root);
  return done;
}

export function isFormatted(command: string): boolean {
  try {
    return document.queryCommandState(command);
  } catch {
    return false;
  }
}

function formatBlock(root: HTMLElement, tag: string): void {
  document.execCommand("formatBlock", false, `<${tag}>`);
  notify(root);
}

export function headingLevel(root: HTMLElement): number | null {
  const heading = closestIn(root, anchor(root), "h1, h2, h3, h4, h5, h6");
  return heading ? Number(heading.tagName.slice(1)) : null;
}

export function toggleHeading(root: HTMLElement, level: number): void {
  formatBlock(root, headingLevel(root) === level ? "p" : `h${level}`);
}

export function inCodeBlock(root: HTMLElement): boolean {
  return Boolean(closestIn(root, anchor(root), "pre"));
}

export function toggleCodeBlock(root: HTMLElement): void {
  const pre = closestIn(root, anchor(root), "pre");
  if (!pre) {
    formatBlock(root, "pre");
    return;
  }
  const copy = pre.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("br").forEach((br) => br.replaceWith("\n"));
  const paragraph = document.createElement("p");
  copy.textContent?.replace(/\n$/, "").split("\n").forEach((line, index) => {
    paragraph.append(...(index ? [document.createElement("br")] : []), line);
  });
  paragraph.append(document.createElement("br"));
  pre.replaceWith(paragraph);
  placeCaret(paragraph);
  notify(root);
}

export function liftLists(root: HTMLElement): boolean {
  let lifted = false;
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  const caret = range ? { node: range.startContainer, offset: range.startOffset } : null;
  for (const list of root.querySelectorAll<HTMLElement>("p > ul, p > ol")) {
    const paragraph = list.parentElement as HTMLElement;
    const rest = [...paragraph.childNodes].filter((node) => node !== list && node.nodeName !== "BR" && node.textContent);
    if (!rest.length) {
      paragraph.replaceWith(list);
      lifted = true;
    }
  }
  if (lifted && caret && root.contains(caret.node)) {
    const restored = document.createRange();
    restored.setStart(caret.node, caret.offset);
    selection?.removeAllRanges();
    selection?.addRange(restored);
  }
  return lifted;
}

export function keepCaretInNewItem(root: HTMLElement): void {
  if (currentTextblock(root)?.closest("li")) {
    return;
  }
  const empty = [...root.querySelectorAll("li")].filter((item) => !item.textContent?.trim());
  if (empty.length === 1) {
    placeCaret(empty[0], false);
  }
}

export type ListKind = "bullet" | "ordered" | "task";

export function listKind(root: HTMLElement): ListKind | null {
  const list = closestIn(root, anchor(root), "ul, ol");
  if (!list) {
    return null;
  }
  return list.hasAttribute("data-task-list") ? "task" : list.tagName === "OL" ? "ordered" : "bullet";
}

function untask(list: Element): void {
  list.removeAttribute("data-task-list");
  for (const item of list.querySelectorAll(":scope > li")) {
    item.removeAttribute("data-checked");
  }
}

function unlist(list: HTMLElement, range: Range): void {
  const items = [...list.children].filter((item) => item.tagName === "LI");
  const picked = items.filter((item) => range.intersectsNode(item));
  const first = items.indexOf(picked[0] ?? items[0]);
  const last = items.indexOf(picked[picked.length - 1] ?? items[0]);
  const after = list.cloneNode(false) as HTMLElement;
  after.append(...items.slice(last + 1));
  const blocks = items.slice(first, last + 1).flatMap((item) => {
    const nested = [...item.children].some((child) => /^(P|UL|OL|BLOCKQUOTE|PRE|TABLE|H[1-6])$/.test(child.tagName));
    if (nested) {
      return [...item.childNodes].filter((node) => node.nodeType === 1 || node.textContent?.trim());
    }
    const paragraph = document.createElement("p");
    paragraph.append(...item.childNodes);
    if (!paragraph.lastChild || paragraph.lastChild.nodeName !== "BR") {
      paragraph.append(document.createElement("br"));
    }
    return [paragraph];
  });
  items.slice(first, last + 1).forEach((item) => item.remove());
  if (after.children.length && list.children.length) {
    const bare = list.hasAttribute("data-ial-above") ? after : list;
    bare.removeAttribute("data-block-ial");
    bare.removeAttribute("data-ial-above");
  }
  list.after(...blocks, ...(after.children.length ? [after] : []));
  if (!list.children.length) {
    list.remove();
  }
  const caret = blocks.find((node): node is Element => node.nodeType === 1);
  if (caret) {
    placeCaret(caret);
  }
}

function relist(list: HTMLElement, kind: ListKind): HTMLElement {
  const range = window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0) : null;
  const caret = range && list.contains(range.startContainer) ? { node: range.startContainer, offset: range.startOffset } : null;
  const next = document.createElement(kind === "ordered" ? "ol" : "ul");
  for (const name of list.getAttributeNames().filter((name) => name !== "data-task-list" && name !== "start")) {
    next.setAttribute(name, list.getAttribute(name) ?? "");
  }
  next.append(...list.childNodes);
  list.replaceWith(next);
  if (caret) {
    const restored = document.createRange();
    restored.setStart(caret.node, caret.offset);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(restored);
  }
  if (kind === "task") {
    next.setAttribute("data-task-list", "");
    for (const item of next.querySelectorAll(":scope > li:not([data-checked])")) {
      item.setAttribute("data-checked", "false");
    }
  } else {
    untask(next);
  }
  return next;
}

function keepingOffset(root: HTMLElement, run: () => void): void {
  const range = selectionIn(root);
  const block = currentTextblock(root);
  const line = range?.collapsed && block ? lineAround(block, range) : null;
  run();
  const item = closestIn(root, anchor(root), "li");
  if (!line || !item || item.textContent !== line.before + line.after) {
    return;
  }
  const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
  let left = line.before.length;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.nodeValue?.length ?? 0;
    if (left <= length) {
      window.getSelection()?.collapse(node, left);
      return;
    }
    left -= length;
  }
}

function lineAround(block: HTMLElement, range: Range): { before: string; after: string } {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let before = "";
  let after = "";
  let past = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeName === "BR") {
      if (past) {
        break;
      }
      before = "";
    } else if (node.nodeType === 3) {
      const value = node.nodeValue ?? "";
      if (node === range.startContainer) {
        before += value.slice(0, range.startOffset);
        after += value.slice(range.startOffset);
        past = true;
      } else if (past || range.comparePoint(node, 0) >= 0) {
        after += value;
        past = true;
      } else {
        before += value;
      }
    }
  }
  return { before, after };
}

export function toggleList(root: HTMLElement, kind: ListKind): void {
  const range = selectionIn(root);
  const current = closestIn(root, anchor(root), "ul, ol");
  if (current && range && listKind(root) === kind) {
    unlist(current, range);
  } else if (current) {
    relist(current, kind);
  } else {
    keepingOffset(root, () => document.execCommand(kind === "ordered" ? "insertOrderedList" : "insertUnorderedList"));
    liftLists(root);
    keepCaretInNewItem(root);
    const list = closestIn(root, anchor(root), "ul, ol");
    if (kind === "task" && list) {
      relist(list, "task");
    }
  }
  notify(root);
}

export function toggleTask(root: HTMLElement, item: HTMLElement): void {
  item.setAttribute("data-checked", item.getAttribute("data-checked") === "true" ? "false" : "true");
  notify(root);
}

export function linkAt(root: HTMLElement): HTMLAnchorElement | null {
  return closestIn(root, anchor(root), "a[href]") as HTMLAnchorElement | null;
}

function setLink(root: HTMLElement, href: string): void {
  const current = linkAt(root);
  if (current) {
    const range = document.createRange();
    range.selectNodeContents(current);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  }
  if (!href) {
    document.execCommand("unlink");
  } else if (current) {
    current.setAttribute("href", href);
  } else if (!selectionIn(root)?.collapsed) {
    document.execCommand("createLink", false, href);
  } else if (selectionIn(root)) {
    const link = document.createElement("a");
    link.href = href;
    link.textContent = href;
    document.execCommand("insertHTML", false, link.outerHTML);
  }
  notify(root);
}

export function askLink(root: HTMLElement): void {
  const href = window.prompt("Link URL (empty to remove)", linkAt(root)?.getAttribute("href") ?? "https://");
  if (href !== null) {
    setLink(root, href.trim());
  }
}

export function insertTable(root: HTMLElement, rows = 3, cols = 3): void {
  const row = (tag: string) => `<tr>${`<${tag}><br></${tag}>`.repeat(cols)}</tr>`;
  insertBlocks(root, `<table><tbody>${row("th")}${row("td").repeat(rows - 1)}</tbody></table>`);
  const table = closestIn(root, anchor(root), "p")?.previousElementSibling;
  const first = table?.tagName === "TABLE" ? table.querySelector("th") : null;
  if (first) {
    placeCaret(first, false);
  }
}

export function insertRule(root: HTMLElement): void {
  insertBlocks(root, "<hr>");
}
