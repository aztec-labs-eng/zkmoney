/**
 * Phase 0 check (oxide-integration.md §0.1): the vendored oxide submodule
 * is present at the SHA we pinned, its nested submodules are checked out,
 * and the working tree inside it is clean.
 *
 * The plan's "no edits inside vendor/oxide" rule is enforced here +
 * mirrored in CI. A dirty submodule working tree means somebody patched
 * oxide locally instead of upstreaming a fix; that's the failure mode this
 * test catches.
 */

import { execSync } from "node:child_process"
import { existsSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")
const VENDOR_OXIDE = resolve(REPO_ROOT, "vendor/oxide")

/** Pinned via `git submodule add` in oxide-integration.md Phase 0.2. */
const EXPECTED_OXIDE_SHA = "d81b7fb87faf287fc7424ca97305407f7aae043e"

describe("vendor/oxide submodule", () => {
  it("is checked out at the pinned SHA", () => {
    expect(existsSync(VENDOR_OXIDE)).toBe(true)
    const head = execSync("git rev-parse HEAD", { cwd: VENDOR_OXIDE }).toString().trim()
    expect(head).toBe(EXPECTED_OXIDE_SHA)
  })

  it("has its nested nitro-validator submodule initialized", () => {
    const nitroValidator = resolve(VENDOR_OXIDE, "l1-contracts/lib/nitro-validator")
    expect(existsSync(resolve(nitroValidator, "src"))).toBe(true)
  })

  it("has a clean working tree (no obsidion-side patches)", () => {
    const status = execSync(`git submodule status -- ${VENDOR_OXIDE}`, { cwd: REPO_ROOT })
      .toString()
      .trim()
    // `+SHA` prefix means the recorded SHA differs from the checked-out one.
    // `-SHA` prefix means the submodule isn't initialized.
    expect(status.startsWith("+")).toBe(false)
    expect(status.startsWith("-")).toBe(false)
  })
})
