#!/usr/bin/env node
// Copies the built native prover into the native module, where the app's build links it.
import { getConfig } from "expo/config"
import { cpSync, existsSync, readFileSync, rmSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const NAME = "ZkmProverV6"
const app = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const built = resolve(app, "../mobile-prover/dist")
const framework = resolve(built, `${NAME}.xcframework`)
const target = resolve(app, `modules/wallet-engine/ios/${NAME}.xcframework`)

if (!existsSync(framework)) {
  console.error(
    `No built prover at ${framework}.\n` +
      "From the repository root, run: pnpm --filter @obsidion/mobile-prover build:xcframework v6",
  )
  process.exit(1)
}

/** Whether iOS version `a` comes before `b`. A part one of them lacks counts as zero. */
function older(a, b) {
  const [x, y] = [a, b].map((version) => version.split(".").map(Number))
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0)
  }
  return false
}

// An app that links a framework built for a later iOS than its own minimum fails at launch there.
const { slices } = JSON.parse(readFileSync(resolve(built, `${NAME}.json`), "utf8"))
for (const slice of Object.keys(slices)) {
  if (!existsSync(resolve(framework, slice, `${NAME}.framework/PrivacyInfo.xcprivacy`))) {
    console.error(
      `The prover's ${slice} slice has no privacy manifest. Build it again: ` +
        "pnpm --filter @obsidion/mobile-prover build:xcframework v6",
    )
    process.exit(1)
  }
}
const needs = Object.values(slices)
  .map((slice) => slice.minimumOs)
  .reduce((a, b) => (older(a, b) ? b : a))
const { plugins = [] } = getConfig(app).exp
const podspec = readFileSync(resolve(app, "modules/wallet-engine/ios/WalletEngine.podspec"), "utf8")
const minimums = {
  "app.config.ts (ios.deploymentTarget under expo-build-properties)": plugins.find(
    (plugin) => plugin[0] === "expo-build-properties",
  )?.[1]?.ios?.deploymentTarget,
  "the module's podspec (s.platforms)": /:ios => '([\d.]+)'/.exec(podspec)?.[1],
}
for (const [where, minimum] of Object.entries(minimums)) {
  if (!minimum || older(minimum, needs)) {
    console.error(`The prover needs iOS ${needs}, and ${where} sets ${minimum ?? "no minimum"}.`)
    process.exit(1)
  }
}
rmSync(target, { recursive: true, force: true })
cpSync(framework, target, { recursive: true })
console.log(`Copied the native prover to ${target}\nRun pod install in ios/ before the next build.`)
