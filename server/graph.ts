import { edgesOf, titleOf, type Note } from "./model";
import { el, btn, tx } from "./ui";

export function graphView(notes: Note[], open: (id: string) => void): HTMLElement {
  const host = el("section", "graph-view"); host.append(el("h2", "", tx("Le fil de tes idées", "Follow your ideas")));
  const allEdges = edgesOf(notes), linked = new Set(allEdges.flatMap(e => [e.source, e.target]));
  const ordered = [...notes].sort((a, b) => Number(linked.has(b.id)) - Number(linked.has(a.id)) || a.path.localeCompare(b.path));
  const shown = ordered.slice(0, 180), ids = new Set(shown.map(n => n.id)), edges = allEdges.filter(e => ids.has(e.source) && ids.has(e.target));
  host.append(el("p", "muted", `${notes.length} ${tx("notes", "notes")} · ${allEdges.length} ${tx("liens", "links")} · [[${tx("Nom de note", "Note name")}]]`));
  if (notes.length > shown.length) host.append(el("p", "muted", tx("Le graphe affiche 180 notes en priorité liées. La liste complète reste à gauche.", "Graph shows up to 180 notes, linked first. The complete list stays in the sidebar.")));
  if (!notes.length) { host.append(el("p", "empty", tx("Crée deux notes et relie-les avec [[Nom de note]].", "Create two notes and connect them with [[Note name]]."))); return host }
  const ns = "http://www.w3.org/2000/svg", svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 1000 650"); svg.setAttribute("role", "img"); svg.setAttribute("aria-label", tx("Graphe des liens entre les notes; liste accessible dessous", "Graph of note links; accessible list below"));
  const positions = new Map<string, { x: number; y: number }>();
  shown.forEach((note, i) => {
    const ring = Math.floor(Math.sqrt(i)), start = ring * ring, count = Math.min(2 * ring + 1, shown.length - start);
    const angle = 2 * Math.PI * (i - start) / Math.max(1, count) + ring * .53, radius = ring === 0 ? 0 : 22 + 19 * ring;
    positions.set(note.id, { x: 500 + Math.cos(angle) * radius * 1.4, y: 325 + Math.sin(angle) * radius });
  });
  for (const edge of edges) {
    const a = positions.get(edge.source)!, b = positions.get(edge.target)!, line = document.createElementNS(ns, "line");
    for (const [k, v] of Object.entries({ x1: a.x, y1: a.y, x2: b.x, y2: b.y })) line.setAttribute(k, String(v)); svg.append(line);
  }
  for (const note of shown) {
    const pos = positions.get(note.id)!, g = document.createElementNS(ns, "g"), circle = document.createElementNS(ns, "circle");
    g.setAttribute("class", "graph-node"); g.setAttribute("role", "button"); g.setAttribute("tabindex", "0"); g.setAttribute("aria-label", note.path);
    circle.setAttribute("cx", String(pos.x)); circle.setAttribute("cy", String(pos.y)); circle.setAttribute("r", linked.has(note.id) ? "7" : "4");
    const label = document.createElementNS(ns, "text"); label.setAttribute("x", String(pos.x + 11)); label.setAttribute("y", String(pos.y + 4)); label.textContent = titleOf(note.path).slice(0, 24);
    const title = document.createElementNS(ns, "title"); title.textContent = note.path; g.append(circle, label, title);
    g.onclick = () => open(note.id); g.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(note.id) } }; svg.append(g);
  }
  host.append(svg);
  const details = el("details"), summary = el("summary", "", tx("Liste des connexions", "Connection list")); details.append(summary);
  const list = el("ul");
  for (const note of shown) {
    const outgoing = allEdges.filter(e => e.source === note.id).length, li = el("li");
    li.append(btn(`${note.path} · ${outgoing} ${tx("liens sortants", "outgoing links")}`, () => open(note.id), "text-button")); list.append(li);
  }
  details.append(list); host.append(details); return host;
}
