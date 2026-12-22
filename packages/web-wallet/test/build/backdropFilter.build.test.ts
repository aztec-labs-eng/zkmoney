// @vitest-environment node
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { build, type Rollup } from "vite"
import { describe, expect, it } from "vitest"

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOTS = [join(HERE, "../../src"), join(HERE, "../../../design-system/src")]

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return cssFiles(path)
    return entry.name.endsWith(".css") ? [path] : []
  })
}

function backdropRules() {
  return ROOTS.flatMap(cssFiles).flatMap((file) => {
    const source = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, (c) =>
      c.replace(/[^\n]/g, " "),
    )
    return [...source.matchAll(/\{([^{}]*)\}/g)]
      .filter((m) => /(^|[;\s])backdrop-filter\s*:/.test(m[1]))
      .map((m) => ({
        at: `${relative(join(HERE, "../../.."), file)}:${
          source.slice(0, m.index).split("\n").length
        }`,
        body: m[1],
      }))
  })
}

async function minify(css: string) {
  const root = mkdtempSync(join(tmpdir(), "backdrop-filter-"))
  try {
    writeFileSync(join(root, "rules.css"), css)
    writeFileSync(join(root, "entry.js"), 'import "./rules.css"\n')
    const result = (await build({
      root,
      configFile: false,
      logLevel: "silent",
      build: {
        write: false,
        cssCodeSplit: false,
        lib: { entry: join(root, "entry.js"), formats: ["es"], cssFileName: "rules" },
      },
    })) as Rollup.RollupOutput | Rollup.RollupOutput[]
    const output = (Array.isArray(result) ? result[0] : result).output
    const asset = output.find(
      (o): o is Rollup.OutputAsset => o.type === "asset" && o.fileName.endsWith(".css"),
    )!
    return String(asset.source)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe("backdrop-filter in the production CSS build", () => {
  it("keeps the unprefixed and the -webkit- declaration in every rule", async () => {
    const rules = backdropRules()
    expect(rules.length).toBeGreaterThan(0)
    const built = await minify(rules.map((rule, i) => `.rule-${i}{${rule.body}}`).join("\n"))
    const lost = rules.filter((_, i) => {
      const body = built.match(new RegExp(`\\.rule-${i}\\{([^}]*)\\}`))?.[1] ?? ""
      return !/(^|;)backdrop-filter:/.test(body) || !/(^|;)-webkit-backdrop-filter:/.test(body)
    })
    expect(lost.map((rule) => rule.at)).toEqual([])
  })
})
