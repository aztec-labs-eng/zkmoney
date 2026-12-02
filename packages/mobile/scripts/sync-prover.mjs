#!/usr/bin/env node
// Copies the built native prover into the native module, where the app's build links it.
import { getConfig } from "expo/config"
import { cpSync, existsSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const NAME = "ZkmProverV6"
const CRS = "zkm-prover-v6-crs"
const app = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const built = resolve(app, "../mobile-prover/dist")
const framework = resolve(built, `${NAME}.xcframework`)
const target = resolve(app, `modules/wallet-engine/ios/${NAME}.xcframework`)
const libraries = resolve(built, "android")
const jniLibs = resolve(app, "modules/wallet-engine/android/src/main/jniLibs")
const crs = resolve(built, CRS)

/** Ships the prover's CRS beside it, so the app's first proof downloads none. */
function syncCrs(to) {
  rmSync(to, { recursive: true, force: true })
  if (existsSync(crs)) cpSync(crs, to, { recursive: true })
  else
    console.warn(`No CRS at ${crs}, so the app's first proof downloads it. Build the prover again.`)
}

// An Android phone that cannot load the library proves with bb.js, so its API level needs no check.
if (existsSync(libraries)) {
  // Only finished builds: build:android writes a version's record after its last library, so each
  // library needs a record that lists it, and each record's libraries must all be there.
  const expected = readdirSync(built)
    .filter((file) => file.endsWith(".android.json"))
    .map((file) => JSON.parse(readFileSync(resolve(built, file), "utf8")))
    .flatMap(({ library, abis }) => Object.keys(abis).map((abi) => `${abi}/lib${library}.so`))
  const present = readdirSync(libraries).flatMap((abi) =>
    readdirSync(resolve(libraries, abi)).map((file) => `${abi}/${file}`),
  )
  const unfinished = [
    ...expected.filter((file) => !present.includes(file)),
    ...present.filter((file) => !expected.includes(file)),
  ]
  if (unfinished.length > 0) {
    console.error(
      `The Android prover build at ${libraries} is unfinished (${unfinished.join(", ")}).\n` +
        "From the repository root, run: pnpm --filter @obsidion/mobile-prover build:android v6",
    )
    process.exit(1)
  }
  rmSync(jniLibs, { recursive: true, force: true })
  cpSync(libraries, jniLibs, { recursive: true })
  syncCrs(resolve(app, `modules/wallet-engine/android/src/main/assets/${CRS}`))
  console.log(`Copied the native prover's Android libraries to ${jniLibs}`)
}

if (!existsSync(framework)) {
  if (existsSync(libraries)) process.exit(0)
  console.error(
    `No built prover at ${framework} or ${libraries}.\n` +
      "From the repository root, run: pnpm --filter @obsidion/mobile-prover build:xcframework v6\n" +
      "or, for Android: pnpm --filter @obsidion/mobile-prover build:android v6",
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
syncCrs(resolve(app, `modules/wallet-engine/ios/${CRS}`))
console.log(`Copied the native prover to ${target}\nRun pod install in ios/ before the next build.`)
