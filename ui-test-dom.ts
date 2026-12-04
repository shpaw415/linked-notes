// Deliberately small DOM model, not a layout engine/browser or a production dependency.
// Native disabled controls, modal ownership, events and deferred fetches are modeled.
type Handler = { fn: (event: any) => unknown; once?: boolean };
export class DomNode {
  [key: string]: any;
  tagName: string; children: DomNode[] = []; parentNode: DomNode | null = null;
  private text = ""; private handlers = new Map<string, Handler[]>();
  className = ""; id = ""; value = ""; dataset: Record<string, string> = {}; attrs: Record<string, string> = {};
  disabled = false; readOnly = false; hidden = false; open = false; selectionStart = 0; selectionEnd = 0;
  constructor(tag: string, text = "") { this.tagName = tag.toUpperCase(); this.text = text }
  get textContent(): string { return this.text + this.children.map(n => n.textContent).join("") }
  set textContent(value: string) { this.text = String(value); this.replaceChildren() }
  get childElementCount(): number { return this.children.length }
  get lastElementChild(): DomNode | undefined { return this.children.at(-1) }
  get isConnected(): boolean { return this === (globalThis as any).document?.documentElement || !!this.parentNode?.isConnected }
  append(...nodes: (DomNode | string)[]): void {
    for (let node of nodes) {
      if (typeof node === "string") node = new DomNode("#text", node);
      node.remove(); node.parentNode = this; this.children.push(node);
      if (this.tagName === "SELECT" && this.children.length === 1) this.value = node.value;
    }
  }
  replaceChildren(...nodes: DomNode[]): void { for (const node of this.children) node.parentNode = null; this.children = []; this.append(...nodes) }
  remove(): void { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(n => n !== this); this.parentNode = null }
  setAttribute(key: string, value: string): void {
    this.attrs[key] = String(value); if (key === "class") this.className = String(value); if (key === "id") this.id = String(value);
  }
  getAttribute(key: string): string | null { return this.attrs[key] ?? null }
  get classList() {
    const node = this;
    return {
      contains(name: string) { return node.className.split(/\s+/).includes(name) },
      toggle(name: string, force?: boolean) {
        const add = force ?? !this.contains(name);
        node.className = node.className.split(/\s+/).filter(s => s && s !== name).concat(add ? [name] : []).join(" "); return add;
      },
      remove(name: string) { this.toggle(name, false) },
    };
  }
  addEventListener(kind: string, fn: Handler["fn"], options: { once?: boolean } = {}): void {
    const handlers = this.handlers.get(kind) || []; handlers.push({ fn, once: options.once }); this.handlers.set(kind, handlers);
  }
  removeEventListener(kind: string, fn: Handler["fn"]): void { this.handlers.set(kind, (this.handlers.get(kind) || []).filter(h => h.fn !== fn)) }
  async emit(kind: string, props: Record<string, unknown> = {}): Promise<any> {
    const event = { target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true }, ...props };
    for (const h of [...(this.handlers.get(kind) || [])]) { await h.fn(event); if (h.once) this.removeEventListener(kind, h.fn) }
    if (typeof this["on" + kind] === "function") await this["on" + kind](event);
    return event;
  }
  async click(): Promise<void> {
    if (this.disabled) return;
    if (this.tagName === "A" && this.download) (globalThis as any).document.downloads.push({ filename: this.download, href: this.href });
    await this.emit("click");
  }
  async type(value: string): Promise<boolean> { if (this.disabled || this.readOnly) return false; this.value = value; await this.emit("input"); return true }
  focus(): void { if (this.isConnected && !this.disabled) (globalThis as any).document.activeElement = this }
  select(): void { this.selectionStart = 0; this.selectionEnd = this.value.length }
  setRangeText(value: string, start: number, end: number): void { this.value = this.value.slice(0, start) + value + this.value.slice(end); this.selectionStart = start; this.selectionEnd = start + value.length }
  showModal(): void { this.open = true }
  close(): void { if (this.open) { this.open = false; void this.emit("close") } }
  private matches(selector: string): boolean {
    const match = selector.match(/^([\w-]+)?(?:\.([\w-]+))?(?:\[([\w-]+)(?:=["\x27]?([^"\x27\]]+)["\x27]?)?\])?$/);
    if (!match) throw new Error("Unsupported fixture selector: " + selector);
    return (!match[1] || this.tagName === match[1].toUpperCase()) && (!match[2] || this.classList.contains(match[2]))
      && (!match[3] || (match[4] === undefined ? !!(this[match[3]] || this.attrs[match[3]]) : String(this[match[3]] ?? this.attrs[match[3]]) === match[4]));
  }
  querySelectorAll(selector: string): DomNode[] {
    const parts = selector.split(/\s+/), found: DomNode[] = [];
    const visit = (node: DomNode) => {
      for (const child of node.children) {
        if (child.matches(parts.at(-1)!)) {
          let parent = child.parentNode, i = parts.length - 2;
          while (parent && i >= 0) { if (parent.matches(parts[i])) i--; parent = parent.parentNode }
          if (i < 0) found.push(child);
        }
        visit(child);
      }
    };
    visit(this); return found;
  }
  querySelector(selector: string): DomNode | null { return this.querySelectorAll(selector)[0] || null }
  closest(selector: string): DomNode | null { let node: DomNode | null = this; while (node) { if (node.matches(selector)) return node; node = node.parentNode } return null }
}

export function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject };
}
export async function flush(): Promise<void> { for (let i = 0; i < 80; i++) await Promise.resolve() }
export function button(host: DomNode, label: string): DomNode {
  const node = host.querySelectorAll("button").find(n => n.textContent === label || n.textContent.endsWith(label));
  if (!node) throw new Error("Fixture button not found: " + label); return node;
}
export function control(form: DomNode, name: string): DomNode {
  const input = form.querySelector(`input[name="${name}"]`);
  if (!input) throw new Error("Fixture input not found: " + name); return input;
}
export function installDOM() {
  const html = new DomNode("html"), body = new DomNode("body"), root = new DomNode("div"), notice = new DomNode("div"), window = new DomNode("window");
  root.id = "fixture-app"; notice.id = "notice"; html.append(body); body.append(root, notice);
  const document = Object.assign(new DomNode("document"), {
    documentElement: html, body, activeElement: null, hidden: false, downloads: [] as { filename: string; href: string }[],
    createElement: (tag: string) => new DomNode(tag), createTextNode: (text: string) => new DomNode("#text", text), createElementNS: (_ns: string, tag: string) => new DomNode(tag),
    getElementById(id: string) { const walk = (node: DomNode): DomNode | undefined => node.id === id ? node : node.children.map(walk).find(Boolean); return walk(html) || null },
    querySelector: (s: string) => html.querySelector(s), querySelectorAll: (s: string) => html.querySelectorAll(s),
  });
  let timerId = 0; const timers = new Map<number, () => void>(), storageTouches: string[] = [];
  const values: Record<string, unknown> = {
    document, window, navigator: { language: "en" }, location: { pathname: "/client/", search: "" },
    localStorage: undefined, sessionStorage: undefined,
    setTimeout: (fn: () => void) => { timers.set(++timerId, fn); return timerId }, clearTimeout: (id: number) => timers.delete(id),
    setInterval: () => ++timerId, clearInterval: () => {}, fetch: async () => { throw new Error("Unstubbed fetch: network disabled") },
  };
  const previous = new Map(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  for (const key of ["localStorage", "sessionStorage"]) {
    const get = () => { storageTouches.push(key); throw new Error("Storage disabled in DOM fixture") };
    Object.defineProperty(globalThis, key, { configurable: true, get }); Object.defineProperty(window, key, { get });
  }
  return { root, body, document, window, timers, storageTouches, restore() { for (const [key, desc] of previous) { if (desc) Object.defineProperty(globalThis, key, desc); else delete (globalThis as any)[key] } } };
}
