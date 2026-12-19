#!/usr/bin/env node
// Builds dist/<framework>.xcframework for one pin: a dynamic framework per iOS slice, named after
// the Aztec major version, so the frameworks of two versions link into one app.
//
// Usage: pnpm build:xcframework <pin>
import {
  cpSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import path from "node:path"
import {
  bundleCrs,
  host,
  IOS_SLICES,
  linkSlice,
  loadPin,
  pkg,
  platformOf,
  read,
  root,
  run,
  sha256,
} from "./lib.mjs"

if (host !== "darwin-arm64")
  throw new Error("The XCFramework builds on an Apple silicon Mac with Xcode")

const [pinName] = process.argv.slice(2)
if (!pinName) {
  console.error("usage: pnpm build:xcframework <pin>")
  process.exit(2)
}
const pin = loadPin(pinName)
const name = pin.framework

const plist = (platform, minOs) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleExecutable</key><string>${name}</string>
  <key>CFBundleIdentifier</key><string>money.zk.${name}</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>${name}</string>
  <key>CFBundlePackageType</key><string>FMWK</string>
  <key>CFBundleShortVersionString</key><string>${pin.aztecVersion}</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleSupportedPlatforms</key><array><string>${platform}</string></array>
  <key>MinimumOSVersion</key><string>${minOs}</string>
</dict>
</plist>
`

const privacy = path.join(pkg, "src/PrivacyInfo.xcprivacy")
const declared = readFileSync(privacy, "utf8")
const REQUIRED_REASON = {
  NSPrivacyAccessedAPICategoryFileTimestamp: [
    "_stat",
    "_fstat",
    "_fstatat",
    "_lstat",
    "_getattrlist",
    "_getattrlistbulk",
    "_fgetattrlist",
    "_getattrlistat",
  ],
  NSPrivacyAccessedAPICategorySystemBootTime: ["_mach_absolute_time"],
  NSPrivacyAccessedAPICategoryDiskSpace: ["_statfs", "_statvfs", "_fstatfs", "_fstatvfs"],
}

const dist = path.join(pkg, "dist")
const xcframework = path.join(dist, `${name}.xcframework`)
const record = path.join(dist, `${name}.json`)
// Removed first, so a build that fails leaves neither a framework nor a record of an earlier one.
rmSync(xcframework, { recursive: true, force: true })
rmSync(record, { force: true })

const built = IOS_SLICES.map((slice) => {
  const out = path.join(pkg, "build", pin.name, slice)
  const install = `@rpath/${name}.framework/${name}`
  const { library, header, minOs } = linkSlice(pin, slice, install, out)
  const framework = path.join(out, `${name}.framework`)
  const binary = path.join(framework, name)
  mkdirSync(path.join(framework, "Headers"), { recursive: true })
  mkdirSync(path.join(framework, "Modules"))
  renameSync(library, binary)
  cpSync(header, path.join(framework, "Headers", `${name}.h`))
  writeFileSync(
    path.join(framework, "Modules/module.modulemap"),
    `framework module ${name} {\n  umbrella header "${name}.h"\n  export *\n}\n`,
  )
  writeFileSync(path.join(framework, "Info.plist"), plist(platformOf(slice), minOs))
  cpSync(privacy, path.join(framework, "PrivacyInfo.xcprivacy"))
  const imported = read("xcrun", ["nm", "-u", binary]).split("\n")
  for (const [category, symbols] of Object.entries(REQUIRED_REASON)) {
    const symbol = imported.find((entry) => symbols.includes(entry.split("$")[0]))
    if (symbol && !declared.includes(category))
      throw new Error(
        `${binary} imports ${symbol}, so src/PrivacyInfo.xcprivacy must declare ${category}`,
      )
  }
  return { slice, framework, sha256: sha256(binary), bytes: statSync(binary).size, minOs }
})

mkdirSync(dist, { recursive: true })
bundleCrs(pin, dist)
run("xcodebuild", [
  "-create-xcframework",
  ...built.flatMap(({ framework }) => ["-framework", framework]),
  "-output",
  xcframework,
])

// The record of this build: each slice's hash, to compare builds by, and the Xcode that linked.
writeFileSync(
  record,
  `${JSON.stringify(
    {
      framework: name,
      symbol: pin.symbol,
      aztecVersion: pin.aztecVersion,
      barretenberg: pin.barretenberg.commit,
      xcode: read("xcodebuild", ["-version"]).replace("\n", ", "),
      slices: Object.fromEntries(
        built.map(({ slice, sha256, bytes, minOs }) => [
          slice,
          { sha256, bytes, minimumOs: minOs },
        ]),
      ),
    },
    null,
    2,
  )}\n`,
)
console.log(`Built ${path.relative(root, xcframework)}`)
