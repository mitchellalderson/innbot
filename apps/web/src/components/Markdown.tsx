// Tiny, safe markdown: paragraphs, lists, fenced code, headings, GFM tables, **bold**, *italic*, `code`,
// [links](url) and @mentions. Builds React nodes; never injects HTML.
import { Fragment, memo, type ReactNode } from "react";
import { usePeople } from "../store/people";

/** Agent mentions in the accent colour; people in plain bold, and you highlighted. */
function mentionClass(mention: string) {
  const p = usePeople.getState().people?.find((x) => x.handle === mention.slice(1).toLowerCase());
  if (!p) return "text-accent-text";
  return p.isYou ? "rounded-sm bg-accent-soft px-0.5 font-medium text-accent-text" : "font-medium text-text";
}

type Block =
  | { t: "p"; text: string }
  | { t: "h"; text: string }
  | { t: "code"; lang: string; text: string }
  | { t: "ul"; items: string[] }
  | { t: "ol"; items: string[]; start: number }
  | { t: "table"; head: string[]; align: Align[]; rows: string[][] };

type Align = "left" | "center" | "right" | undefined;

/** Splits a `| a | b |` row into cells; a pipe inside `code` or escaped as \| stays in its cell. */
export function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  const cells: string[] = [];
  let cur = "";
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === "\\" && s[i + 1] === "|") { cur += "|"; i++; continue; }
    if (c === "`") inCode = !inCode;
    if (c === "|" && !inCode) { cells.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  if (cur.trim() !== "" || !s.trimEnd().endsWith("|")) cells.push(cur.trim());
  return cells;
}

const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const isTableStart = (lines: string[], i: number) =>
  lines[i]!.includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]!) && lines[i + 1]!.includes("-") &&
  (lines[i]!.trim().startsWith("|") || lines[i + 1]!.includes("|"));

export function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const fence = /^```(\w*)\s*$/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i]!)) body.push(lines[i++]!);
      i++; // closing fence (or end: an unclosed fence still renders as code, never as broken text)
      out.push({ t: "code", lang: fence[1] ?? "", text: body.join("\n") });
      continue;
    }
    if (/^\s*$/.test(line)) { i++; continue; }
    if (isTableStart(lines, i)) {
      const head = splitRow(line);
      const align: Align[] = splitRow(lines[i + 1]!).map((c) =>
        c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : undefined,
      );
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes("|") && !/^\s*$/.test(lines[i]!)) rows.push(splitRow(lines[i++]!));
      out.push({ t: "table", head, align, rows });
      continue;
    }
    if (/^#{1,6}\s/.test(line)) { out.push({ t: "h", text: line.replace(/^#+\s*/, "") }); i++; continue; }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i]!)) items.push(lines[i++]!.replace(/^\s*[-*]\s+/, ""));
      out.push({ t: "ul", items });
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      // Keep the source number: a nested bullet list between items splits one numbered list in two.
      const start = Number(/^\s*(\d+)/.exec(line)![1]);
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i]!)) items.push(lines[i++]!.replace(/^\s*\d+[.)]\s+/, ""));
      out.push({ t: "ol", items, start });
      continue;
    }
    const para: string[] = [lines[i++]!];
    while (i < lines.length && !/^\s*$/.test(lines[i]!) && !isTableStart(lines, i) && !/^```/.test(lines[i]!) && !/^\s*([-*]|\d+[.)])\s+/.test(lines[i]!) && !/^#{1,6}\s/.test(lines[i]!)) para.push(lines[i++]!);
    out.push({ t: "p", text: para.join("\n") });
  }
  return out;
}

const INLINE_SRC = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)|(\[[^\]]+\]\((https?:\/\/[^)\s]+)\))|(@[a-z][a-z0-9-]*)/g;

export function inline(text: string, key = ""): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let n = 0;
  // A fresh regex per call: inline() recurses for **bold**, and a shared /g regex would reset lastIndex.
  const re = new RegExp(INLINE_SRC.source, "g");
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const k = `${key}-${n++}`;
    const s = m[0];
    if (m[1]) out.push(<code key={k}>{s.slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong key={k}>{inline(s.slice(2, -2), k)}</strong>);
    else if (m[3]) out.push(<em key={k}>{s.slice(1, -1)}</em>);
    else if (m[4]) {
      const label = /^\[([^\]]+)\]/.exec(s)?.[1] ?? s;
      out.push(
        <a key={k} href={m[5]} target="_blank" rel="noreferrer noopener">
          {label}
        </a>,
      );
    } else if (m[6]) out.push(<span key={k} className={mentionClass(s)}>{s}</span>);
    last = m.index + s.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out.map((x, i) => (typeof x === "string" ? <Fragment key={`${key}t${i}`}>{withBreaks(x)}</Fragment> : x));
}

function withBreaks(s: string): ReactNode {
  const parts = s.split("\n");
  return parts.map((p, i) => (
    <Fragment key={i}>
      {p}
      {i < parts.length - 1 && <br />}
    </Fragment>
  ));
}

export const Markdown = memo(function Markdown({ text, className, caret }: { text: string; className?: string; caret?: boolean }) {
  const blocks = parseBlocks(text);
  usePeople((s) => s.people); // restyle @people once they've loaded
  return (
    <div className={`prose-msg ${className ?? ""}`}>
      {blocks.map((b, i) => {
        const last = caret && i === blocks.length - 1;
        const cls = last ? "caret" : undefined;
        switch (b.t) {
          case "p":
            return <p key={i} className={cls}>{inline(b.text, `b${i}`)}</p>;
          case "h":
            return <p key={i} className={cls}><strong>{inline(b.text, `b${i}`)}</strong></p>;
          case "code":
            return <pre key={i} className={cls}><code>{b.text}</code></pre>;
          case "table":
            return (
              <div key={i} className={`table-wrap ${cls ?? ""}`}>
                <table>
                  <thead>
                    <tr>
                      {b.head.map((c, j) => (
                        <th key={j} style={b.align[j] ? { textAlign: b.align[j] } : undefined}>{inline(c, `b${i}-h${j}`)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, ri) => (
                      <tr key={ri}>
                        {b.head.map((_, j) => (
                          <td key={j} style={b.align[j] ? { textAlign: b.align[j] } : undefined}>{inline(r[j] ?? "", `b${i}-${ri}-${j}`)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "ul":
          case "ol": {
            const L = b.t;
            return (
              <L key={i} {...(b.t === "ol" && b.start !== 1 ? { start: b.start } : {})}>
                {b.items.map((it, j) => (
                  <li key={j} className={last && j === b.items.length - 1 ? "caret" : undefined}>
                    {inline(it, `b${i}-${j}`)}
                  </li>
                ))}
              </L>
            );
          }
        }
      })}
      {caret && blocks.length === 0 && <p className="caret" />}
    </div>
  );
});
