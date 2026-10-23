import { createHash } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { digest } from "./release.ts"
import type { ResolvedTarget } from "./target.ts"

export function bundleDigest(directory: string): string {
  const entries: [string, string][] = []
  function visit(relative: string) {
    for (const entry of readdirSync(join(directory, relative), { withFileTypes: true })) {
      const path = relative ? `${relative}/${entry.name}` : entry.name
      if (entry.isDirectory()) visit(path)
      else if (path !== "deployment-build.json") {
        if (!entry.isFile()) throw new Error(`Unexpected wallet artifact: ${path}`)
        entries.push([
          path,
          createHash("sha256")
            .update(readFileSync(join(directory, path)))
            .digest("hex"),
        ])
      }
    }
  }
  visit("")
  return digest(entries.sort(([a], [b]) => a.localeCompare(b, "en")))
}

export function verifyPasskeyTarget(target: ResolvedTarget, directory: string) {
  const passkey = JSON.parse(readFileSync(join(directory, "passkey-target.json"), "utf8"))
  if (
    passkey.environment !== "dev" ||
    passkey.rpId !== target.passkeyRpId ||
    passkey.installation !== target.installation ||
    passkey.profileUrl !== target.configProfileUrl ||
    passkey.profileId !== target.expectedProfileId
  )
    throw new Error("Incorrect wallet build inputs")
}

export function verifyBundle(target: ResolvedTarget, directory: string) {
  verifyPasskeyTarget(target, directory)
  const bundle = JSON.parse(readFileSync(join(directory, "deployment-build.json"), "utf8"))
  if (
    bundle.registrationMode !== target.registrationMode ||
    bundle.target !== target.target ||
    bundle.generation !== target.generation ||
    bundle.origin !== target.walletOrigin ||
    bundle.rpId !== target.passkeyRpId ||
    bundle.profileId !== target.expectedProfileId ||
    bundle.bundleSha256 !== bundleDigest(directory)
  ) {
    throw new Error("Wallet artifact does not match the selected installation or its build digest")
  }
  return bundle
}
