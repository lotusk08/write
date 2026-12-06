import { isNoteType, type NoteType } from "./blog.ts";
import {
  collapsibleAt,
  galleryAt,
  headingLevel,
  imageRun,
  inCodeBlock,
  inStyledItalic,
  isFormatted,
  linkAt,
  listKind,
  quoteAt,
  selectionIn,
  type ListKind,
} from "./commands.ts";

export interface ToolState {
  heading: number | null;
  bold: boolean;
  italic: boolean;
  strike: boolean;
  superscript: boolean;
  subscript: boolean;
  code: boolean;
  filepath: boolean;
  link: boolean;
  list: ListKind | null;
  quote: boolean;
  note: NoteType | null;
  codeBlock: boolean;
  collapsible: boolean;
  gallery: boolean;
  canGallery: boolean;
}

export function emptyTools(): ToolState {
  return {
    heading: null,
    bold: false,
    italic: false,
    strike: false,
    superscript: false,
    subscript: false,
    code: false,
    filepath: false,
    link: false,
    list: null,
    quote: false,
    note: null,
    codeBlock: false,
    collapsible: false,
    gallery: false,
    canGallery: false,
  };
}

function insideOf(root: HTMLElement, range: Range | null, selector: string): boolean {
  const at = range
    ? range.startContainer.nodeType === 1
      ? (range.startContainer as Element)
      : range.startContainer.parentElement
    : null;
  const found = at?.closest(selector);
  return Boolean(found && found !== root && root.contains(found));
}

/** Whether what is typed next comes out bold and italic, pending marks included. */
export function typingMarks(root: HTMLElement): { bold: boolean; italic: boolean } {
  const range = selectionIn(root);
  if (!range) {
    return { bold: false, italic: false };
  }
  return {
    bold: isFormatted("bold"),
    italic: inStyledItalic(root) ? insideOf(root, range, "em, i") : isFormatted("italic"),
  };
}

/**
 * How the next letters will look: bold and italic as drawn, pending marks
 * included. Unlike the toolbar's italic, this counts text a quote sets in
 * italics (author, poem), so the caret matches the letters beside it.
 */
export function lookOfTyping(root: HTMLElement): { bold: boolean; italic: boolean } {
  if (!selectionIn(root)) {
    return { bold: false, italic: false };
  }
  return { bold: isFormatted("bold"), italic: isFormatted("italic") };
}

export function readTools(root: HTMLElement): ToolState {
  const range = selectionIn(root);
  const inside = (selector: string) => insideOf(root, range, selector);
  const quote = quoteAt(root);
  const gallery = galleryAt(root);
  const run = imageRun(root);
  const note = quote?.getAttribute("data-note");
  const typing = Boolean(range);
  const marks = typingMarks(root);
  return {
    heading: headingLevel(root),
    bold: marks.bold,
    italic: marks.italic,
    strike: typing && isFormatted("strikeThrough"),
    superscript: typing && isFormatted("superscript"),
    subscript: typing && isFormatted("subscript"),
    code: inside("code") && !inside("pre"),
    filepath: inside("code.filepath"),
    link: Boolean(linkAt(root)),
    list: listKind(root),
    quote: Boolean(quote),
    note: isNoteType(note) ? note : null,
    codeBlock: inCodeBlock(root),
    collapsible: Boolean(collapsibleAt(root)),
    gallery: Boolean(gallery),
    canGallery: Boolean(gallery) || run.length > 1,
  };
}
