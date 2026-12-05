import React from 'react';

/**
 * Minimal safe markdown renderer: headings, bold, italics, lists, tables, code.
 * No raw HTML — user content is treated as text only.
 *
 * Phase 7 — extracted from ChatPage so the inbox page can render announcement
 * bodies with the same formatting as chat answers. Pure presentational; the
 * parser is unchanged from the inline version that lived in ChatPage.tsx.
 */
export function MarkdownLite({ text }: { text: string }) {
  const lines = text.split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (/^```/.test(line)) {
      // A fenced code block. The model uses these for formulae and
      // worked calculations — a formula written across several lines
      // cannot be set as a paragraph without the layout breaking, so
      // the fence is what keeps it readable.
      //
      // The fence is dropped and its contents are kept verbatim.
      const lang = line.slice(3).trim();
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) {
        body.push(lines[i]);
        i++;
      }
      // Skip the closing fence if it is there.
      if (i < lines.length && /^```/.test(lines[i])) i++;
      blocks.push(
        <pre key={i} className="md-code" data-lang={lang || undefined}>
          <code>{body.join('\n')}</code>
        </pre>
      );
      continue;
    }
    if (/^#{1,3}\s+/.test(line)) {
      const level = line.match(/^#{1,3}/)![0].length;
      const txt = line.replace(/^#{1,3}\s+/, '');
      // The heading level is preserved. This used to render both `#` and
      // `##` as an `<h2>`, which collapsed the top of the hierarchy —
      // a document whose sections were `#` and `###` read as one flat
      // level of headings.
      const Tag: any = level === 1 ? 'h1' : level === 2 ? 'h2' : 'h3';
      blocks.push(<Tag key={i}>{renderInline(txt)}</Tag>);
      i++;
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ''));
        i++;
      }
      blocks.push(<ul key={i}>{items.map((it, idx) => <li key={idx}>{renderInline(it)}</li>)}</ul>);
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i++;
      }
      blocks.push(<ol key={i}>{items.map((it, idx) => <li key={idx}>{renderInline(it)}</li>)}</ol>);
      continue;
    }
    if (line.startsWith('|')) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i].startsWith('|')) {
        rows.push(lines[i].split('|').slice(1, -1).map((c) => c.trim()));
        i++;
      }
      const isSep = rows.length > 1 && rows[1].every((c) => /^[-:]+$/.test(c));
      const body = isSep ? [rows[0], ...rows.slice(2)] : rows;
      if (body.length > 0) {
        const [head, ...rest] = body;
        blocks.push(
          <table key={i}>
            <thead>
              <tr>{head.map((c, idx) => <th key={idx}>{renderInline(c)}</th>)}</tr>
            </thead>
            <tbody>
              {rest.map((row, r) => (
                <tr key={r}>
                  {row.map((c, idx) => <td key={idx}>{renderInline(c)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        );
      }
      continue;
    }
    // paragraph (gather lines until blank)
    const buf: string[] = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^#{1,3}\s+/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !lines[i].startsWith('|') &&
      // A fence ends the paragraph — otherwise the fence's own lines
      // are gathered into the paragraph and the block below is never
      // recognised.
      !/^```/.test(lines[i])
    ) {
      buf.push(lines[i]);
      i++;
    }
    blocks.push(<p key={i}>{renderInline(buf.join(' '))}</p>);
  }

  return <>{blocks}</>;
}

function renderInline(text: string): React.ReactNode {
  // bold **x**, italic *x*, code `x`
  const nodes: React.ReactNode[] = [];
  let rest = text;
  let key = 0;
  const re = /(\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`)/;
  while (rest.length > 0) {
    const m = rest.match(re);
    if (!m) {
      nodes.push(<span key={key++}>{rest}</span>);
      break;
    }
    if (m.index && m.index > 0) nodes.push(<span key={key++}>{rest.slice(0, m.index)}</span>);
    if (m[2]) nodes.push(<strong key={key++}>{m[2]}</strong>);
    else if (m[3]) nodes.push(<em key={key++}>{m[3]}</em>);
    else if (m[4]) nodes.push(<code key={key++}>{m[4]}</code>);
    rest = rest.slice(m.index! + m[0].length);
  }
  return nodes;
}