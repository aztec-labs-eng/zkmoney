#!/usr/bin/env node
// Copies the built wallet page into the native module, where the app's build bundles it.
import { cpSync, existsSync, rmSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const built = resolve(app, "../mobile-engine/dist")
const target = resolve(app, "modules/wallet-engine/ios/engine-page")

if (!existsSync(resolve(built, "index.html"))) {
  console.error(
    `No built page at ${built}.\nFrom the repository root, run: pnpm build:mobile-engine`,
  )
  process.exit(1)
}
rmSync(target, { recursive: true, force: true })
cpSync(built, target, { recursive: true })
console.log(`Copied the wallet page to ${target}`)
