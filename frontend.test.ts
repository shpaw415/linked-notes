import { describe, expect, test } from "bun:test";
import { crc32, edgesOf, normalizePath, resolveLink, tagsOf, titleOf, wikiLinks, zipMarkdown, type Note } from "./server/model";

function note(id: string, path: string, content = "", deletedAt: number | null = null): Note {
  return { id, path, content, revision: 1, updatedAt: 1, deletedAt };
}
describe("portable Markdown model", () => {
  test("links distinguish explicit paths, relative paths, missing and ambiguous names", () => {
    const notes = [note("1", "Root.md"), note("2", "Work/Idea.md"), note("3", "Private/Idea.md"), note("4", "Archive/Old.md", "", 1)];
    expect(resolveLink("Idea", "Root.md", notes)).toBeNull();
    expect(resolveLink("Idea", "Work/Root.md", notes)?.id).toBe("2");
    expect(resolveLink("Work/Idea#Heading|Read", "Root.md", notes)?.id).toBe("2");
    expect(resolveLink("Work%2FIdea.md", "Root.md", notes)?.id).toBe("2");
    expect(resolveLink("Old", "Root.md", notes)).toBeNull();
    expect(resolveLink("Missing", "Root.md", notes)).toBeNull();
  });
  test("wiki links, tags and graph use saved content, no code fences or duplicates", () => {
    expect(wikiLinks("[[Idea|Alias]] [[Folder/File#Top]]\n```\n[[not-a-link]]\n```")).toEqual(["Idea", "Folder/File"]);
    expect(tagsOf("# Heading\n#équipe #project/one #équipe\n```\n#hidden\n```")).toEqual(["équipe", "project/one"]);
    const notes = [note("a", "First.md", "[[Second]] [[Second]] [[missing]]"), note("b", "Second.md")];
    expect(edgesOf(notes)).toEqual([{ source: "a", target: "b" }]);
    expect(normalizePath("cafe\u0301.md")).toBe("café"); expect(titleOf("Folder/Hello.MD")).toBe("Hello");
  });
  test("export is a real CRC32-valid UTF-8 ZIP preserving exact Markdown and folders", async () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
    const notes = [{ path: "Dossier/Idée.md", content: "# Café\n\n[[Suite]]\n" }, { path: "Suite.md", content: "" }];
    const bytes = new Uint8Array(await zipMarkdown(notes).arrayBuffer()), d = new DataView(bytes.buffer);
    let cursor = 0;
    for (const expected of notes) {
      expect(d.getUint32(cursor, true)).toBe(0x04034b50); expect(d.getUint16(cursor + 6, true)).toBe(0x800);
      const size = d.getUint32(cursor + 18, true), nameLength = d.getUint16(cursor + 26, true);
      expect(new TextDecoder().decode(bytes.slice(cursor + 30, cursor + 30 + nameLength))).toBe(expected.path);
      const data = bytes.slice(cursor + 30 + nameLength, cursor + 30 + nameLength + size);
      expect(new TextDecoder().decode(data)).toBe(expected.content); expect(crc32(data)).toBe(d.getUint32(cursor + 14, true));
      cursor += 30 + nameLength + size;
    }
    expect(d.getUint32(cursor, true)).toBe(0x02014b50); expect(d.getUint32(bytes.length - 22, true)).toBe(0x06054b50);
    expect(d.getUint16(bytes.length - 12, true)).toBe(2);
  });
  test("browser bundle transpiles without any external runtime package", async () => {
    const result = await Bun.build({ entrypoints: [new URL("server/app.ts", import.meta.url).pathname], target: "browser", write: false });
    expect(result.success).toBe(true); expect(result.outputs.length).toBeGreaterThan(0);
    const text = await result.outputs[0].text(); expect(text).not.toContain("node_modules");
  });
  test("public routes exclude owner administration and root shell", async () => {
    const manifest = await Bun.file(new URL("open-bot.plugin.json", import.meta.url)).json();
    expect(manifest.dashboard.pages.publicRoutes).toEqual(["/client", "/client/*", "/client-api/*"]);
    expect(manifest.opencode).toBeUndefined(); expect(manifest.cron).toBeUndefined();
  });
});
