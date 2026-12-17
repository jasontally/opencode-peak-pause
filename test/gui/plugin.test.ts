import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const root = resolve(import.meta.dir, "../..")

describe("Peak Pause GUI manifest", () => {
  test("plugin.toml matches the Psychoscript schema and package", () => {
    const manifest = Bun.TOML.parse(readFileSync(resolve(root, "gui/plugin.toml"), "utf8")) as Record<string, unknown>
    const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as {
      version: string
      files: string[]
      exports: Record<string, string>
    }
    const schema = JSON.parse(
      readFileSync(resolve(root, "node_modules/@opencode/plugin/gui-experimental/plugin.schema.json"), "utf8"),
    ) as { required: string[]; properties: Record<string, { enum?: string[]; pattern?: string; items?: { enum?: string[] } }> }

    for (const key of Object.keys(manifest)) expect(schema.properties[key]).toBeDefined()
    for (const key of schema.required) expect(manifest[key]).toBeDefined()
    expect(String(manifest.id)).toMatch(new RegExp(schema.properties.id!.pattern!))
    expect(manifest.version).toBe(pkg.version)
    expect(String(manifest.contract)).toMatch(new RegExp(schema.properties.contract!.pattern!))
    expect(manifest.description).toBeString()
    const capabilities = manifest.capabilities as string[]
    const allowed = schema.properties.capabilities?.items?.enum ?? []
    expect(capabilities).toContain("server-write")
    for (const capability of capabilities) expect(allowed).toContain(capability)
    expect(pkg.exports["./gui-experimental"]).toBe("./gui/plugin.toml")
    expect(pkg.files).toContain("gui")
    expect(pkg.files).not.toContain("dist")
  })
})
