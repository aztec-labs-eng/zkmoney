#!/usr/bin/env node
// Oxide commits the compiled artifacts of the Noir packages the wallet builds under
// vendor/oxide/noir-projects/<package>/pinned/ (its noir-projects/pin.sh). Oxide's own build and
// codegen read <package>/target/, so this copies a pin there instead of compiling the package.
//
// Usage: oxide-pins.mjs <package...>

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const NOIR_PROJECTS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../vendor/oxide/noir-projects",
)

export const hasOxidePin = (pkg) => existsSync(resolve(NOIR_PROJECTS, pkg, "pinned"))

// Writes only changed files, so an unchanged pin keeps target/ mtimes.
export function extractOxidePin(pkg) {
  const pinned = resolve(NOIR_PROJECTS, pkg, "pinned")
  const files = existsSync(pinned) ? readdirSync(pinned).filter((f) => f.endsWith(".json")) : []
  if (!files.length) throw new Error(`vendor/oxide/noir-projects/${pkg} has no pinned artifact`)
  const target = resolve(NOIR_PROJECTS, pkg, "target")
  mkdirSync(target, { recursive: true })
  for (const file of files) {
    const bytes = readFileSync(resolve(pinned, file))
    const out = resolve(target, file)
    if (!existsSync(out) || !readFileSync(out).equals(bytes)) writeFileSync(out, bytes)
  }
  return files
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const pkgs = process.argv.slice(2)
  if (!pkgs.length) {
    console.error("usage: oxide-pins.mjs <package...>")
    process.exit(1)
  }
  try {
    for (const pkg of pkgs)
      console.log(`extracted Oxide pin ${pkg}: ${extractOxidePin(pkg).join(", ")}`)
  } catch (err) {
    console.error(`oxide-pins: ${err.message}`)
    process.exit(1)
  }
}
