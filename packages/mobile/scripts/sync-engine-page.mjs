#!/usr/bin/env node
// Copies the built wallet page into the native module, where the app's build bundles it.
import { getConfig } from "expo/config"
import { cpSync, existsSync, readFileSync, rmSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const built = resolve(app, "../mobile-engine/dist")
// Each platform's build bundles the page from its own side of the module.
const targets = [
  resolve(app, "modules/wallet-engine/ios/engine-page"),
  resolve(app, "modules/wallet-engine/android/src/main/assets/engine-page"),
]

const request = resolve(built, "passkey.json")

if (
  !["index.html", "passkey.json", "signing.json"].every((file) => existsSync(resolve(built, file)))
) {
  console.error(
    `No built page at ${built}.\nFrom the repository root, run: pnpm build:mobile-engine`,
  )
  process.exit(1)
}
// iOS asks for a passkey only under a domain the app names, so no other page could sign in.
const { rpId } = JSON.parse(readFileSync(request, "utf8"))
const { associatedDomains = [] } = getConfig(app).exp.ios ?? {}
if (rpId !== "localhost" && !associatedDomains.includes(`webcredentials:${rpId}`)) {
  console.error(
    `The page was built for the passkey domain ${rpId}, and this build of the app names ${associatedDomains.join(
      ", ",
    )}.\n` +
      "Set APP_VARIANT to the build that names the page's domain (app.config.ts), or build the page for this one.",
  )
  process.exit(1)
}
for (const target of targets) {
  rmSync(target, { recursive: true, force: true })
  cpSync(built, target, { recursive: true })
  console.log(`Copied the wallet page to ${target}`)
}
