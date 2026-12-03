import { el, tx } from "./ui";

export interface MarkdownOptions { follow: (link: string) => void; exists: (link: string) => boolean }
export function renderMarkdown(source: string, options: MarkdownOptions): HTMLElement {
  const out = el("article", "markdown"), clipped = source.length > 120000;
  const lines = source.slice(0, 120000).split("\n").slice(0, 4000);
  function inline(text: string, host: HTMLElement): void {
    const tokens = /`([^`\n]+)`|\[\[([^\]\n]{1,240})\]\]|!\[([^\]\n]*)\]\(([^)\n]*)\)|\[([^\]\n]+)\]\(([^)\n]{1,1000})\)|\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|\*([^*\n]+)\*/g;
    let cursor = 0;
    for (const match of text.matchAll(tokens)) {
      host.append(document.createTextNode(text.slice(cursor, match.index))); cursor = match.index! + match[0].length;
      if (match[1]) host.append(el("code", "", match[1]));
      else if (match[2]) {
        const target = match[2].split("|")[0], label = match[2].split("|")[1] || target;
        const link = el("button", options.exists(target) ? "wiki" : "wiki missing", label); link.type = "button";
        if (!options.exists(target)) link.title = tx("Lien absent ou ambigu", "Missing or ambiguous link");
        link.onclick = () => options.follow(target); host.append(link);
      } else if (match[3] !== undefined) {
        host.append(el("span", "image-placeholder", "▧ " + (match[3] || tx("Image externe non chargée", "External image not loaded"))));
      } else if (match[5]) {
        const url = match[6];
        if (/^https?:\/\//i.test(url)) {
          try { const parsed = new URL(url); if (parsed.protocol === "https:" || parsed.protocol === "http:") {
            const a = el("a", "", match[5]); a.href = parsed.href; a.target = "_blank"; a.rel = "noopener noreferrer"; host.append(a);
          } } catch { host.append(document.createTextNode(match[5])) }
        } else if (/\.md(?:#.*)?$/i.test(url) && !url.includes(":")) {
          const b = el("button", "wiki", match[5]); b.type = "button"; b.onclick = () => options.follow(url); host.append(b);
        } else host.append(document.createTextNode(match[5]));
      } else if (match[7]) host.append(el("strong", "", match[7]));
      else if (match[8]) host.append(el("s", "", match[8]));
      else if (match[9]) host.append(el("em", "", match[9]));
    }
    host.append(document.createTextNode(text.slice(cursor)));
  }
  let paragraph: HTMLParagraphElement | null = null, list: HTMLUListElement | HTMLOListElement | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("```")) {
      const pre = el("pre"), code = el("code"), contents: string[] = [];
      for (i++; i < lines.length && !lines[i].startsWith("```"); i++) contents.push(lines[i]);
      code.textContent = contents.join("\n"); pre.append(code); out.append(pre); paragraph = null; list = null; continue;
    }
    if (!line.trim()) { paragraph = null; list = null; continue }
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const h = document.createElement("h" + heading[1].length); inline(heading[2], h); out.append(h); paragraph = null; list = null; continue;
    }
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) { out.append(el("hr")); paragraph = null; list = null; continue }
    if (/^>\s?/.test(line)) {
      const q = el("blockquote"); inline(line.replace(/^>\s?/, ""), q); out.append(q); paragraph = null; list = null; continue;
    }
    const item = line.match(/^\s*(?:([-+*])|\d+\.)\s+(.*)$/);
    if (item) {
      const kind = item[1] ? "UL" : "OL";
      if (!list || list.tagName !== kind) { list = el(kind === "UL" ? "ul" : "ol"); out.append(list) }
      const li = el("li"), task = item[2].match(/^\[([ xX])\]\s+(.*)$/);
      if (task) { const checkbox = el("input"); checkbox.type = "checkbox"; checkbox.checked = task[1] !== " "; checkbox.disabled = true; checkbox.setAttribute("aria-label", task[2]); li.append(checkbox); inline(task[2], li) }
      else inline(item[2], li);
      list.append(li); paragraph = null; continue;
    }
    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1])) {
      const wrap = el("div", "table-scroll"), table = el("table"), head = el("thead"), hr = el("tr");
      const cells = (s: string) => s.replace(/^\s*\||\|\s*$/g, "").split("|").slice(0, 32);
      for (const cell of cells(line)) { const th = el("th"); inline(cell.trim(), th); hr.append(th) }
      head.append(hr); table.append(head); const body = el("tbody");
      i += 2;
      for (; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++) {
        const row = el("tr"); for (const cell of cells(lines[i])) { const td = el("td"); inline(cell.trim(), td); row.append(td) } body.append(row);
      }
      i--; table.append(body); wrap.append(table); out.append(wrap); paragraph = null; list = null; continue;
    }
    list = null;
    if (!paragraph) { paragraph = el("p"); out.append(paragraph) } else paragraph.append(el("br"));
    inline(line, paragraph);
  }
  if (!source.trim()) out.append(el("p", "muted", tx("Cette note est vide.", "This note is empty.")));
  if (clipped || source.split("\n").length > 4000) out.append(el("p", "muted", tx("Aperçu tronqué pour rester fluide. La source complète est conservée.", "Preview clipped for performance. The complete source is preserved.")));
  return out;
}
