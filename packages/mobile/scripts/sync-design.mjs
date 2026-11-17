#!/usr/bin/env node
// Copies @obsidion/design-core into the app: its modules into src/ds/core and the static Sen fonts into
// assets/fonts. The app is no workspace member, so it holds copies, which src/ds/design.test.ts checks.
import { copyFileSync, mkdirSync, readdirSync, rmSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { staticFonts } from "../../design/core/src/fonts.ts"

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const source = resolve(app, "../design/core")
const modules = resolve(app, "src/ds/core")

rmSync(modules, { recursive: true, force: true })
mkdirSync(modules)
for (const file of readdirSync(resolve(source, "src"))) {
  copyFileSync(resolve(source, "src", file), resolve(modules, file))
}
for (const { file } of Object.values(staticFonts)) {
  copyFileSync(resolve(source, "fonts", file), resolve(app, "assets/fonts", file))
}
console.log(`Copied @obsidion/design-core into ${modules} and assets/fonts`)
