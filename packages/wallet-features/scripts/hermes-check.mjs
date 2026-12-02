// Bundles every source file with Metro, as the React Native app bundles the files it imports, and
// compiles the bundle with the Hermes compiler. The app runs this package's Selectors in Hermes, so a
// file that Metro cannot resolve or Hermes cannot compile fails here, not on a phone. Until S9 it
// skips src/flows/ and the files that carry a skip marker: see SKIPPED_UNTIL_S9 and MARKER.
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import Metro from "metro"

const require = createRequire(import.meta.url)
const fromMetro = createRequire(require.resolve("metro"))
const root = path.resolve(import.meta.dirname, "..")
const repo = path.resolve(root, "../..")
const src = path.join(root, "src")
const hermesc = path.join(
  path.dirname(require.resolve("hermes-compiler/package.json")),
  "hermesc",
  { linux: "linux64-bin", darwin: "osx-bin", win32: "win64-bin" }[process.platform] ?? "",
  process.platform === "win32" ? "hermesc.exe" : "hermesc",
)
if (!existsSync(hermesc) || (process.platform === "linux" && process.arch !== "x64"))
  throw new Error(`hermes-compiler ships no hermesc for ${process.platform}-${process.arch}`)

// src/flows/ holds the flows and Tasks. They import front-core and the SDK and run where the engine
// runs, the web wallet and the mobile app's hidden web view, not Hermes. S9's native PXE removes the
// hidden web view: delete this skip then, and the check bundles the whole package again. The
// package README describes this split.
const SKIPPED_UNTIL_S9 = `flows${path.sep}`
// A file outside src/flows/ that still runs front-core at run time cannot load in Hermes before S9
// either. It says so on a line of its own, naming the issue that removes the skip:
// `// hermes-check: skipped until S9 -- ZKM-<n>`. A marker that names no issue fails the check.
const MARKER = /^\/\/ hermes-check:.*$/m
const TAGGED = / -- ZKM-\d+$/

const sources = readdirSync(src, { recursive: true })
  .filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts"))
  .filter((file) => !file.startsWith(SKIPPED_UNTIL_S9))
  .sort()
const markers = new Map(
  sources.flatMap((file) => {
    const marker = MARKER.exec(readFileSync(path.join(src, file), "utf8"))
    return marker ? [[file, marker[0]]] : []
  }),
)
const untagged = [...markers].filter(([, marker]) => !TAGGED.test(marker)).map(([file]) => file)
if (untagged.length > 0)
  throw new Error(`end each hermes-check marker with -- ZKM-<n>: ${untagged.join(", ")}`)
const files = sources.filter((file) => !markers.has(file))
if (files.length === 0) throw new Error(`no source files under ${src}`)

const out = mkdtempSync(path.join(tmpdir(), "wallet-features-hermes-"))
// Metro keeps its file map in the temp directory, so this run's goes with the run.
process.env.TMPDIR = out
try {
  const entry = path.join(out, "entry.js")
  writeFileSync(
    entry,
    files.map((file) => `require(${JSON.stringify(path.join(src, file))})\n`).join(""),
  )
  const config = await Metro.loadConfig(
    { cwd: root, config: undefined },
    {
      projectRoot: root,
      watchFolders: [out, repo],
      cacheStores: [],
      // CI3 gives a test two cores.
      maxWorkers: 2,
      reporter: { update: () => {} },
      resolver: {
        sourceExts: ["ts", "js", "mjs", "cjs", "json"],
        // Workspace packages resolve to their source, as they do for typecheck and tests.
        unstable_conditionNames: ["source", "require", "import", "react-native"],
        blockList: [/\/\.git\//, /\/\.test-all\//],
        // A NodeNext package such as core names a TypeScript sibling with .js, as tsc expects.
        resolveRequest: (context, name, platform) => {
          if (/^\.\.?\/.*\.js$/.test(name) && context.originModulePath.endsWith(".ts")) {
            try {
              return context.resolveRequest(context, name.slice(0, -3), platform)
            } catch {}
          }
          return context.resolveRequest(context, name, platform)
        },
      },
      transformer: {
        babelTransformerPath: require.resolve("@react-native/metro-babel-transformer"),
        asyncRequireModulePath: fromMetro.resolve("metro-runtime/src/modules/asyncRequire"),
        enableBabelRuntime: false,
      },
    },
  )
  const started = Date.now()
  const bundle = path.join(out, "bundle.js")
  for (const platform of ["ios", "android"]) {
    await Metro.runBuild(config, {
      entry,
      out: bundle,
      platform,
      dev: false,
      minify: false,
      unstable_transformProfile: "hermes-stable",
    })
    execFileSync(
      hermesc,
      ["-emit-binary", "-O", "-w", "-out", path.join(out, "bundle.hbc"), bundle],
      {
        stdio: "inherit",
      },
    )
  }
  const count = `${files.length} source file${files.length === 1 ? "" : "s"}`
  console.log(
    `Metro bundles and hermesc compiles ${count} for ios and android in ${Date.now() - started} ms`,
  )
  if (markers.size > 0) console.log(`Skipped by marker until S9: ${[...markers.keys()].join(", ")}`)
} finally {
  rmSync(out, { recursive: true, force: true })
}
