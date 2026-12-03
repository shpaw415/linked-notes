// Plugin smoke test — `bun test` from the plugin root (ob-plugin doctor runs
// it automatically when *.test.ts files exist). Keep it fast and hermetic.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

const manifest = JSON.parse(
  readFileSync(new URL("./open-bot.plugin.json", import.meta.url), "utf8"),
) as {
  id?: unknown
  version?: unknown
  files?: { name: string; source: string }[]
  dashboard?: { pages?: { entry?: string } }
}

describe("plugin smoke", () => {
  test("manifest is well-formed", () => {
    expect(manifest.id).toBeString()
    expect(manifest.version).toBeString()
  })

  test("every declared files[] source exists on disk", () => {
    for (const file of manifest.files ?? []) {
      expect(
        () => readFileSync(new URL(`./${file.source}`, import.meta.url)),
        `files[] source ${file.source} is missing from the checkout`,
      ).not.toThrow()
    }
  })

  test("page server entry is a declared files[] name", () => {
    const entry = manifest.dashboard?.pages?.entry
    if (!entry) return
    expect(
      (manifest.files ?? []).some((file) => file.name === entry),
    ).toBe(true)
  })
})
