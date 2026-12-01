#!/usr/bin/env node
// Builds dist/android/<abi>/lib<library>.so for one pin: a shared library per Android ABI, named
// after the Aztec major version, so the libraries of two versions load into one app.
//
// Usage: pnpm build:android <pin>
import { cpSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { ANDROID_SLICES, bundleCrs, linkShared, loadPin, pkg, root, sha256 } from "./lib.mjs"

const [pinName] = process.argv.slice(2)
if (!pinName) {
  console.error("usage: pnpm build:android <pin>")
  process.exit(2)
}
const pin = loadPin(pinName)

const dist = path.join(pkg, "dist")
const libraries = path.join(dist, "android")
const record = path.join(dist, `${pin.framework}.android.json`)
// This version's libraries and record are removed first, so a build that fails leaves neither. Other
// versions' libraries stay, so a migration's app ships both.
rmSync(record, { force: true })
for (const slice of ANDROID_SLICES) {
  rmSync(path.join(libraries, slice.replace(/^android-/, ""), `lib${pin.library}.so`), {
    force: true,
  })
}

const built = ANDROID_SLICES.map((slice) => {
  const { library, minApi, ndk, check } = linkShared(
    pin,
    slice,
    path.join(pkg, "build", pin.name, slice),
  )
  const abi = slice.replace(/^android-/, "")
  const shipped = path.join(libraries, abi, path.basename(library))
  mkdirSync(path.dirname(shipped), { recursive: true })
  cpSync(library, shipped)
  return { abi, ndk, minApi, check, sha256: sha256(shipped), bytes: statSync(shipped).size }
})

bundleCrs(pin, dist)

// The record of this build: each library's hash, to compare builds by, and the NDK it linked with.
writeFileSync(
  record,
  `${JSON.stringify(
    {
      library: pin.library,
      symbols: [pin.symbol, pin.jni, pin.jniStep, pin.jniFinish],
      aztecVersion: pin.aztecVersion,
      barretenberg: pin.barretenberg.commit,
      ndk: built[0].ndk,
      abis: Object.fromEntries(
        built.map(({ abi, sha256, bytes, minApi, check }) => [
          abi,
          { sha256, bytes, minimumApi: minApi, needed: check.needed },
        ]),
      ),
    },
    null,
    2,
  )}\n`,
)
console.log(`Built ${path.relative(root, libraries)}`)
