// Fails when front-core's `./headless` entry reaches React or an image, through any chain of
// imports inside the package. Lint keeps each import in its folder; this check sees the whole graph.
import path from "node:path"
import ts from "typescript"

const root = path.resolve(import.meta.dirname, "..")
const src = path.join(root, "src") + path.sep
const entry = path.join(src, "headless.ts")
const react = /^(react|react-dom|react-router-dom)(\/|$)/
const image = /\.(png|svg|jpe?g|gif|webp)$/

const config = ts.getParsedCommandLineOfConfigFile(
  path.join(root, "tsconfig.json"),
  {},
  {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (d) => {
      throw new Error(ts.flattenDiagnosticMessageText(d.messageText, "\n"))
    },
  },
)
const host = ts.createCompilerHost(config.options)
const importer = new Map([[entry, undefined]])
const queue = [entry]
const failures = []

const chain = (file) => {
  const files = []
  for (let f = file; f; f = importer.get(f)) files.unshift(path.relative(root, f))
  return files.join(" -> ")
}

while (queue.length > 0) {
  const file = queue.pop()
  // JSX compiles to an import of react/jsx-runtime that no import statement shows.
  if (/\.[jt]sx$/.test(file)) {
    failures.push(`${chain(file)} holds JSX`)
    continue
  }
  const { importedFiles } = ts.preProcessFile(ts.sys.readFile(file), true, true)
  for (const { fileName } of importedFiles) {
    if (react.test(fileName) || image.test(fileName)) {
      failures.push(`${chain(file)} imports ${fileName}`)
      continue
    }
    // Follow every import that lands in this package's source, its own package name included.
    const resolved = ts.resolveModuleName(fileName, file, config.options, host).resolvedModule
    const target = resolved?.resolvedFileName
    if (!target?.startsWith(src) || importer.has(target)) continue
    importer.set(target, file)
    queue.push(target)
  }
}

if (failures.length > 0) {
  console.error("./headless must reach no React and no image:")
  for (const failure of failures) console.error(`  ${failure}`)
  process.exit(1)
}
console.log(`./headless reaches ${importer.size} files, none with React or an image`)
