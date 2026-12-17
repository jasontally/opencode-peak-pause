import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"

const root = resolve(import.meta.dir, "../..")

type PluginStub = { defineWindow: (setup: (ctx: unknown) => void) => unknown }

/** Loads the CommonJS GUI part the way OpenCode Desktop does, with a stub plugin module. */
export function loadGui(plugin: PluginStub): unknown {
  const cache = new Map<string, unknown>()
  const load = (file: string): unknown => {
    if (cache.has(file)) return cache.get(file)
    const module = { exports: {} as unknown }
    cache.set(file, module.exports)
    const source = readFileSync(file, "utf8")
    const require = (id: string) => {
      if (id === "@opencode/plugin") return plugin
      if (id.startsWith("./")) return load(resolve(dirname(file), `${id}.js`))
      throw new Error(`Unexpected require: ${id}`)
    }
    new Function("require", "module", "exports", source)(require, module, module.exports)
    cache.set(file, module.exports)
    return module.exports
  }
  return load(resolve(root, "gui/init.js"))
}

export function loadLocale(name: string): Record<string, string> {
  return JSON.parse(readFileSync(resolve(root, "gui/locales", name), "utf8")) as Record<string, string>
}
