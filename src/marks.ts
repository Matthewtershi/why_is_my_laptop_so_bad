// Bold (Ctrl+B) and highlight (Ctrl+H) for plain textareas.
//
// A textarea can't style part of its text, so the text stays plain and the
// formatting is kept beside it as ranges. Those are painted on a layer directly
// behind the textarea: the yellow, and a thicker copy of the bold letters. The
// layer has to lay text out exactly as the textarea does, which is why bold is
// an outline (no change in letter widths) rather than a font weight.
//
// As in lists.ts, the range arithmetic is pure so it can be tested without a DOM.
import { parseItem } from "./lists";

export type Kind = "b" | "h";
export type Mark = { k: Kind; from: number; to: number };

const KINDS: Kind[] = ["h", "b"];
const DELIM: Record<Kind, string> = { b: "**", h: "==" };

/** Sorted, with overlapping or touching ranges joined and empty ones dropped. */
function tidy(marks: Mark[]): Mark[] {
  const out: Mark[] = [];
  for (const k of KINDS) {
    let last: Mark | undefined;
    for (const m of marks.filter((m) => m.k === k && m.to > m.from).sort((a, b) => a.from - b.from)) {
      if (last && m.from <= last.to) last.to = Math.max(last.to, m.to);
      else out.push((last = { ...m }));
    }
  }
  return out;
}

const has = (marks: Mark[], k: Kind, pos: number) => marks.some((m) => m.k === k && m.from <= pos && pos < m.to);

export function setMark(marks: Mark[], k: Kind, from: number, to: number, on: boolean): Mark[] {
  if (on) return tidy([...marks, { k, from, to }]);
  return tidy(
    marks.flatMap((m) =>
      m.k !== k ? [m] : [{ ...m, to: Math.min(m.to, from) }, { ...m, from: Math.max(m.from, to) }]
    )
  );
}

/** Mark the selection, or clear it if everything in it is already marked. */
export function toggleMark(text: string, marks: Mark[], k: Kind, from: number, to: number): Mark[] {
  // Selecting a whole line picks up its line break; marking that would carry
  // the formatting on to whatever is typed on the next line.
  while (to > from && text[to - 1] === "\n") to--;
  let all = true;
  for (let i = from; i < to && all; i++) all = /\s/.test(text[i]) || has(marks, k, i);
  return setMark(marks, k, from, to, !all);
}

/** Does text typed at `pos` pick up this formatting from the text before it? */
const carries = (marks: Mark[], k: Kind, pos: number) => pos > 0 && has(marks, k, pos - 1);

/**
 * What changed between two versions of the text: old[from, to) became
 * now[from, from + len). The caret settles ties ("aa" -> "aaa": which one?).
 */
function diffAt(old: string, now: string, caret: number) {
  const short = Math.min(old.length, now.length);
  let from = 0;
  while (from < short && old[from] === now[from]) from++;
  let tail = 0;
  while (tail < short && old[old.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
  if (from + tail > short) {
    tail = Math.max(short - from, Math.min(tail, now.length - caret));
    from = short - tail;
  }
  return { from, to: old.length - tail, len: now.length - tail - from };
}

/** Move the marks along with an edit. */
export function rebase(marks: Mark[], old: string, now: string, caret: number): Mark[] {
  const { from, to, len } = diffAt(old, now, caret);
  const cut = (p: number) => (p <= from ? p : p < to ? from : p - (to - from));
  let out = tidy(
    marks.map((m) => {
      const a = cut(m.from);
      const b = cut(m.to);
      return { ...m, from: a >= from ? a + len : a, to: b > from ? b + len : b };
    })
  );
  if (!len) return out;
  for (const k of KINDS) {
    // Replaced text keeps the formatting of what it replaced. Typing at the end
    // of a marked stretch extends it, but Enter there starts a clean line.
    const on = to > from ? has(marks, k, from) : carries(marks, k, from) && (now[from] !== "\n" || has(marks, k, from));
    if (on) out = setMark(out, k, from, from + len, true);
  }
  return out;
}

// ---- Markdown, for the Dailys files ----

/** `**bold**` and `==highlight==`, one line at a time and always nested cleanly. */
export function toMarkdown(text: string, marks: Mark[]): string {
  let next = 0;
  return text
    .split("\n")
    .map((line) => {
      const start = next;
      next += line.length + 1;
      const lead = parseItem(line)?.len ?? 0;
      // Markers have to hug the text, and stay out of a list item's "- ".
      const fit = ([a, b]: [number, number]): [number, number] => {
        a = Math.max(a, lead);
        b = Math.min(b, line.length);
        while (a < b && /\s/.test(line[a])) a++;
        while (b > a && /\s/.test(line[b - 1])) b--;
        return [a, b];
      };
      const on = (k: Kind) => marks.filter((m) => m.k === k).map((m): [number, number] => [m.from - start, m.to - start]);
      const some = ([a, b]: [number, number]) => b > a;
      const hl = on("h").map(fit).filter(some);
      // Bold is cut wherever a highlight starts or stops, so it sits inside one.
      const edges = hl.flat().sort((a, b) => a - b);
      const bold = on("b")
        .flatMap(([a, b]) => {
          const stops = [a, ...edges.filter((e) => e > a && e < b), b];
          return stops.slice(1).map((s, i) => fit([stops[i], s]));
        })
        .filter(some);
      let out = "";
      for (let i = 0; i <= line.length; i++) {
        if (bold.some((r) => r[1] === i)) out += DELIM.b;
        if (hl.some((r) => r[1] === i)) out += DELIM.h;
        if (hl.some((r) => r[0] === i)) out += DELIM.h;
        if (bold.some((r) => r[0] === i)) out += DELIM.b;
        out += line[i] ?? "";
      }
      return out;
    })
    .join("\n");
}

/** The reverse, for display. Anything that isn't a matched pair stays as typed. */
export function fromMarkdown(md: string): { text: string; marks: Mark[] } {
  const url = /https?:\/\/[^\s<>"']+/y;
  const stars = /\*+|=+/y;
  let text = "";
  let marks: Mark[] = [];
  md.split("\n").forEach((line, n) => {
    if (n) text += "\n";
    const open: { k: Kind; at: number }[] = [];
    let i = 0;
    while (i < line.length) {
      // Links can contain "==", so they are taken whole, short of the marker
      // that closes a marked link.
      url.lastIndex = i;
      const link = url.exec(line)?.[0];
      if (link) {
        let end = link.length;
        for (const k of KINDS) {
          const at = open.some((o) => o.k === k) ? link.lastIndexOf(DELIM[k], end - 2) : -1;
          if (at > 0) end = at;
        }
        text += link.slice(0, end);
        i += end;
        continue;
      }
      stars.lastIndex = i;
      const run = stars.exec(line)?.[0] ?? line[i];
      // One is punctuation, four or more is a ruled line.
      if (run.length === 2 || run.length === 3) {
        const k: Kind = run[0] === "*" ? "b" : "h";
        const was = open.findIndex((o) => o.k === k);
        if (was >= 0 && text.length > open[was].at && /\S/.test(line[i - 1])) {
          text += run.slice(2);
          marks.push({ k, from: open[was].at, to: text.length });
          open.splice(was, 1);
          i += run.length;
          continue;
        }
        if (was < 0 && /\S/.test(line[i + 2] ?? " ")) {
          open.push({ k, at: text.length });
          i += 2;
          continue;
        }
      }
      text += run;
      i += run.length;
    }
    // Never closed, so it was just text: put it back.
    for (const { k, at } of open.reverse()) {
      text = text.slice(0, at) + DELIM[k] + text.slice(at);
      marks = marks.map((m) => ({ ...m, from: m.from >= at ? m.from + 2 : m.from, to: m.to > at ? m.to + 2 : m.to }));
    }
  });
  return { text, marks: tidy(marks) };
}

// ---- DOM ----

/** Append text[from, to) to `el`, with a span around each marked stretch. */
export function appendInk(el: HTMLElement, text: string, marks: Mark[], from = 0, to = text.length) {
  const inside = marks.flatMap((m) => [m.from, m.to]).filter((p) => p > from && p < to);
  const stops = [...new Set([from, ...inside, to])].sort((a, b) => a - b);
  for (let i = 0; i + 1 < stops.length; i++) {
    const part = text.slice(stops[i], stops[i + 1]);
    const cls = KINDS.filter((k) => has(marks, k, stops[i])).map((k) => `ink-${k}`);
    if (!cls.length) {
      el.append(part);
      continue;
    }
    const span = document.createElement("span");
    span.className = cls.join(" ");
    span.textContent = part;
    el.append(span);
  }
}

const same = (a: Mark[], b: Mark[]) => JSON.stringify(a) === JSON.stringify(b);

// The last thing copied out of any of our textareas. The clipboard only holds
// plain text, so this is how formatting survives a cut and paste.
let clip: { text: string; marks: Mark[] } | null = null;

const SNAPS_MAX = 200;

export class Ink {
  marks: Mark[] = [];
  private text = "";
  // Ctrl+B / Ctrl+H with nothing selected: applies to what is typed next.
  private pending: { at: number; on: Partial<Record<Kind, boolean>> } | null = null;
  // Formatting isn't on the browser's undo stack, so it gets its own, used
  // whenever the text is back to what it was when the formatting was applied.
  private undo: { text: string; before: Mark[]; after: Mark[] }[] = [];
  private redo: { text: string; before: Mark[]; after: Mark[] }[] = [];
  // Marks for texts that lost something, so undoing a delete restores both.
  private snaps = new Map<string, Mark[]>();
  private layer = document.createElement("div");
  private inner = document.createElement("div");
  private frame = 0;

  /** `onChange` runs when only the formatting changed; typing fires `input`. */
  constructor(private el: HTMLTextAreaElement, private onChange: () => void) {
    this.layer.className = "ink-layer";
    this.layer.setAttribute("aria-hidden", "true");
    this.inner.className = `${el.className} ink-text`;
    this.layer.append(this.inner);
    el.before(this.layer);

    el.addEventListener("input", (e) => this.onInput((e as InputEvent).inputType ?? ""));
    el.addEventListener("keydown", (e) => this.onKey(e));
    el.addEventListener("scroll", () => this.syncScroll());
    for (const type of ["copy", "cut"]) el.addEventListener(type, () => this.remember());
    document.addEventListener("selectionchange", () => {
      if (this.pending && el.selectionEnd !== this.pending.at) this.pending = null;
    });
    new ResizeObserver(() => this.paint()).observe(el);
  }

  /** Call after setting the textarea's value from code. */
  load(marks: Mark[] = []) {
    this.text = this.el.value;
    this.marks = tidy(marks.map((m) => ({ ...m, to: Math.min(m.to, this.text.length) })));
    this.pending = null;
    this.undo = [];
    this.redo = [];
    this.snaps.clear();
    this.paint();
  }

  private toggle(k: Kind) {
    const { selectionStart: from, selectionEnd: to } = this.el;
    if (from === to) {
      const on = this.pending?.on ?? {};
      this.pending = { at: from, on: { ...on, [k]: !(on[k] ?? carries(this.marks, k, from)) } };
      return;
    }
    const before = this.marks;
    const after = toggleMark(this.text, before, k, from, to);
    if (same(before, after)) return;
    this.undo.push({ text: this.text, before, after });
    this.redo = [];
    this.apply(after);
  }

  private apply(marks: Mark[]) {
    this.marks = marks;
    if (this.snaps.has(this.text)) this.snaps.set(this.text, marks);
    this.paint();
    this.onChange();
  }

  private onKey(e: KeyboardEvent) {
    if (e.isComposing || !e.ctrlKey || e.altKey || e.metaKey) return;
    const key = e.key.toLowerCase();
    if (!e.shiftKey && (key === "b" || key === "h")) {
      e.preventDefault();
      this.toggle(key);
      return;
    }
    const back = key === "z" && !e.shiftKey;
    if (!back && key !== "y" && !(key === "z" && e.shiftKey)) return;
    const [stack, other] = back ? [this.undo, this.redo] : [this.redo, this.undo];
    const step = stack[stack.length - 1];
    if (!step || step.text !== this.text || !same(this.marks, back ? step.after : step.before)) return;
    e.preventDefault();
    other.push(stack.pop()!);
    this.apply(back ? step.before : step.after);
  }

  private onInput(type: string) {
    const old = this.text;
    const now = this.el.value;
    const caret = this.el.selectionEnd;
    const history = type.startsWith("history");
    const { from, to, len } = diffAt(old, now, caret);

    if (to > from || this.snaps.has(old)) {
      this.snaps.delete(old);
      this.snaps.set(old, this.marks);
      if (this.snaps.size > SNAPS_MAX) this.snaps.delete(this.snaps.keys().next().value as string);
    }
    let marks = (history && this.snaps.get(now)) || rebase(this.marks, old, now, caret);

    if (!history) {
      this.redo = [];
      if (clip && /^insertFrom/.test(type) && now.slice(caret - clip.text.length, caret) === clip.text) {
        const at = caret - clip.text.length;
        for (const k of KINDS) marks = setMark(marks, k, at, caret, false);
        marks = tidy([...marks, ...clip.marks.map((m) => ({ ...m, from: m.from + at, to: m.to + at }))]);
      } else if (this.pending && len && this.pending.at === from) {
        for (const k of KINDS) {
          const on = this.pending.on[k];
          if (on !== undefined) marks = setMark(marks, k, from, from + len, on);
        }
      }
    }
    this.pending = null;
    this.text = now;
    this.marks = marks;
    this.paint();
  }

  private remember() {
    const { selectionStart: a, selectionEnd: b } = this.el;
    if (a === b) return;
    const marks = this.marks.map((m) => ({ ...m, from: Math.max(m.from, a) - a, to: Math.min(m.to, b) - a }));
    clip = { text: this.text.slice(a, b), marks: tidy(marks) };
  }

  private paint() {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => {
      const { el, layer, inner } = this;
      inner.replaceChildren();
      // Nothing to paint, or the view is hidden and there is nothing to measure;
      // the resize observer repaints once it is back on screen.
      if (!this.marks.length || el.clientWidth === 0) return;
      layer.style.left = `${el.offsetLeft}px`;
      layer.style.top = `${el.offsetTop}px`;
      layer.style.width = `${el.clientWidth}px`;
      layer.style.height = `${el.clientHeight}px`;
      appendInk(inner, this.text, this.marks);
      this.syncScroll();
    });
  }

  private syncScroll() {
    this.inner.style.transform = `translateY(${-this.el.scrollTop}px)`;
  }
}
