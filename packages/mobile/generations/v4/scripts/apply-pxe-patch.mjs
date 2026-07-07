// Re-apply the syncContractNotes PXE patch after npm install / npm ci.
//
// The patch is the repo's canonical pnpm-format git diff (patches/). npm has no
// patch mechanism and patch-package rejects pnpm-format patches, so apply the
// diff directly with `patch -p1`. Idempotent: skips when the method is already
// present (a re-install of an already-patched tree, or a partial install).
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const root = dirname(here) // generations/v4
const patch = join(root, "patches", "@aztec__pxe@4.3.0.patch")
const pkg = join(root, "node_modules", "@aztec", "pxe")
const marker = join(pkg, "dest", "pxe.js")

if (!existsSync(pkg)) {
  console.log("[apply-pxe-patch] @aztec/pxe not installed — nothing to patch")
  process.exit(0)
}
if (existsSync(marker) && readFileSync(marker, "utf8").includes("syncContractNotes")) {
  console.log("[apply-pxe-patch] syncContractNotes already present — skipping")
  process.exit(0)
}
execFileSync("patch", ["-p1", "-i", patch], { cwd: pkg, stdio: "inherit" })
console.log("[apply-pxe-patch] applied syncContractNotes patch to @aztec/pxe")
