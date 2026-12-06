// The editor draws its own caret so it can show how the next letters will
// look: slanted while italic is on, heavier while bold is on. The native caret
// is hidden in the post while `host` carries data-caret, and this bar takes
// its place inside `host`, so it scrolls with the text. It never touches the
// editable DOM.

export interface CaretMarks {
  bold: boolean;
  italic: boolean;
}

/** Where a collapsed range draws, in client coordinates, or null. */
export function caretBox(range: Range): { left: number; top: number; height: number } | null {
  const rects = range.getClientRects();
  const rect = rects[rects.length - 1];
  if (rect && rect.height > 0) {
    return { left: rect.left, top: rect.top, height: rect.height };
  }
  // An empty line (<p><br></p>) or a point between elements has no text box:
  // stand at the start of the element the caret is in, one line tall.
  const container = range.startContainer;
  const node = container.nodeType === Node.ELEMENT_NODE
    ? ((container.childNodes[range.startOffset] ?? container.childNodes[range.startOffset - 1] ?? container) as Node)
    : container;
  const element = node.nodeType === Node.ELEMENT_NODE && (node as Element).tagName !== "BR" ? (node as Element) : node.parentElement;
  if (!element) {
    return null;
  }
  const box = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  const size = parseFloat(style.fontSize) || 16;
  const line = parseFloat(style.lineHeight) || size * 1.4;
  const height = Math.min(line, size * 1.25);
  return {
    left: box.left + (parseFloat(style.paddingLeft) || 0),
    top: box.top + (parseFloat(style.paddingTop) || 0) + (line - height) / 2,
    height,
  };
}

export function drawnCaret(root: HTMLElement, host: HTMLElement, marks: () => CaretMarks) {
  const bar = document.createElement("span");
  bar.className = "editor-caret";
  bar.setAttribute("aria-hidden", "true");
  host.append(bar);
  host.toggleAttribute("data-caret", true);
  let frame = 0;

  const hide = () => {
    bar.hidden = true;
  };
  const update = () => {
    frame = 0;
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    if (!range || !range.collapsed || document.activeElement !== root || !root.contains(range.startContainer) || !document.hasFocus()) {
      hide();
      return;
    }
    const box = caretBox(range);
    if (!box) {
      hide();
      return;
    }
    const origin = host.getBoundingClientRect();
    const { bold, italic } = marks();
    bar.hidden = false;
    // `translate`, not `transform`: it applies before the italic `rotate`, so the lean
    // pivots at the caret's foot instead of swinging the whole offset.
    bar.style.translate = `${box.left - origin.left}px ${box.top - origin.top}px`;
    bar.style.height = `${box.height}px`;
    bar.classList.toggle("is-bold", bold);
    bar.classList.toggle("is-italic", italic);
    // Hold steady while the caret moves or text goes in; blink once it rests.
    for (const animation of bar.getAnimations()) {
      animation.currentTime = 0;
    }
  };
  const refresh = () => {
    if (!frame) {
      frame = window.requestAnimationFrame(update);
    }
  };

  const layout = new ResizeObserver(refresh);
  layout.observe(root);
  document.addEventListener("selectionchange", refresh);
  root.addEventListener("input", refresh);
  root.addEventListener("keyup", refresh);
  root.addEventListener("focus", refresh);
  root.addEventListener("blur", refresh);
  window.addEventListener("focus", refresh);
  window.addEventListener("blur", refresh);
  window.addEventListener("resize", refresh);
  refresh();

  return {
    refresh,
    stop() {
      window.cancelAnimationFrame(frame);
      layout.disconnect();
      document.removeEventListener("selectionchange", refresh);
      root.removeEventListener("input", refresh);
      root.removeEventListener("keyup", refresh);
      root.removeEventListener("focus", refresh);
      root.removeEventListener("blur", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("blur", refresh);
      window.removeEventListener("resize", refresh);
      host.removeAttribute("data-caret");
      bar.remove();
    },
  };
}
