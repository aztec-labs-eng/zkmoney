#!/usr/bin/env node
// The parity test of one pin, with no phone: builds the prover's entry point for this Mac, proves
// barretenberg's own pinned transactions with it in normal and low memory mode, and checks each
// proof with the `bb` that the Aztec release ships. Prints time and peak memory per proof.
//
// Usage: pnpm test:parity <pin> [--simulator | --android] [flow...]
//                                                      (no flow: every pinned transaction)
//   --simulator  prove with the simulator framework that build.mjs made, in an iOS simulator.
//                Nothing is measured there.
//   --android    on Linux x86_64: prove with a library for Linux that links as build-android.mjs
//                links an Android one, and check the Android libraries that it built.
// Env:   CRS_PATH   CRS folder (default: one in the build cache, filled on first use)
//        SIMULATOR  the simulator's name or UDID, to pick one of several booted ones
//                   (default: the booted one)
import { spawnSync } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import path from "node:path"
import {
  cache,
  checkShared,
  digest,
  host,
  linkShared,
  linkSlice,
  loadPin,
  pkg,
  read,
  root,
  run,
  sha256,
  unpackPinned,
  xcode,
} from "./lib.mjs"

const simulator = process.argv.includes("--simulator")
const android = process.argv.includes("--android")
const [pinName, ...only] = process.argv
  .slice(2)
  .filter((arg) => arg !== "--simulator" && arg !== "--android")
if (!pinName || (simulator && android)) {
  console.error("usage: pnpm test:parity <pin> [--simulator | --android] [flow...]")
  process.exit(2)
}
if (host !== (android ? "linux-x64" : "darwin-arm64"))
  throw new Error(
    android
      ? "The Android parity test runs on Linux x86_64"
      : "The parity test runs on an Apple silicon Mac with Xcode, and on Linux with --android",
  )
const pin = loadPin(pinName)
const slice = simulator ? "ios-arm64-simulator" : android ? "linux-x64" : "macos-arm64"
const out = path.join(pkg, "build", pin.name, "parity", slice)
const crs = path.resolve(root, process.env.CRS_PATH || path.join(cache, "crs"))
mkdirSync(crs, { recursive: true })

/** Reads the msgpack subset the PXE's steps file uses: maps, arrays, strings, bytes, integers. */
function unpack(buf) {
  let at = 0
  const uint = (size) => {
    const value = size === 8 ? Number(buf.readBigUInt64BE(at)) : buf.readUIntBE(at, size)
    at += size
    return value
  }
  const bytes = (length) => buf.subarray(at, (at += length))
  const list = (length) => Array.from({ length }, value)
  const map = (length) => Object.fromEntries(Array.from({ length }, () => [value(), value()]))
  const value = () => {
    const type = buf[at++]
    if (type < 0x80) return type
    if (type < 0x90) return map(type & 0x0f)
    if (type < 0xa0) return list(type & 0x0f)
    if (type < 0xc0) return bytes(type & 0x1f).toString()
    if (type === 0xc0) return null
    if (type === 0xc2 || type === 0xc3) return type === 0xc3
    if (type >= 0xc4 && type <= 0xc6) return bytes(uint(1 << (type - 0xc4)))
    if (type >= 0xcc && type <= 0xcf) return uint(1 << (type - 0xcc))
    if (type >= 0xd9 && type <= 0xdb) return bytes(uint(1 << (type - 0xd9))).toString()
    if (type === 0xdc || type === 0xdd) return list(uint(2 << (type - 0xdc)))
    if (type === 0xde || type === 0xdf) return map(uint(2 << (type - 0xde)))
    throw new Error(`Unsupported msgpack type 0x${type.toString(16)} at byte ${at - 1}`)
  }
  return value()
}

const verifier = pin.parity.verifier[host]
const bb = path.join(unpackPinned(verifier, "verifier"), verifier.bin)
const version = read(bb, ["--version"])
if (version !== pin.aztecVersion)
  throw new Error(`The verifier is bb ${version}, not ${pin.aztecVersion}`)
const verifies = (proof, vk) =>
  spawnSync(bb, ["verify", "--scheme", "chonk", "-c", crs, "-p", proof, "-k", vk], {
    stdio: "ignore",
  }).status === 0

const inputs = unpackPinned(pin.parity.inputs, "inputs")
const stepsOf = (flow) => path.join(inputs, flow, "ivc-inputs.msgpack")
const pinned = readdirSync(inputs)
  .filter((flow) => existsSync(stepsOf(flow)))
  .sort()
const unknown = only.filter((flow) => !pinned.includes(flow))
if (unknown.length > 0) throw new Error(`No pinned transaction is named ${unknown.join(", ")}`)
const flows = only.length > 0 ? only : pinned

/** What the test driver links: on the Mac a library linked as build.mjs links a slice. */
function macLibrary() {
  const { library, minOs } = linkSlice(pin, slice, `@rpath/lib${pin.symbol}.dylib`, out)
  return { minOs, link: [library, "-Wl,-rpath,@executable_path"] }
}

/** What the test driver links in the simulator: the framework whose hash build.mjs recorded. */
function simulatorFramework() {
  const record = path.join(pkg, "dist", `${pin.framework}.json`)
  if (!existsSync(record))
    throw new Error(`No built framework: run build:xcframework ${pin.name} first`)
  const { barretenberg, slices } = JSON.parse(readFileSync(record, "utf8"))
  if (barretenberg !== pin.barretenberg.commit)
    throw new Error(
      `The built framework is of another commit: run build:xcframework ${pin.name} again`,
    )
  const built = slices[slice]
  const frameworks = path.join(pkg, "dist", `${pin.framework}.xcframework`, slice)
  const framework = path.join(frameworks, `${pin.framework}.framework`)
  if (sha256(path.join(framework, pin.framework)) !== built.sha256)
    throw new Error(`${framework} is not the build that ${record} records`)
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  cpSync(path.join(framework, "Headers", `${pin.framework}.h`), path.join(out, "zkm_prover.h"))
  return {
    minOs: built.minimumOs,
    link: ["-F", frameworks, "-framework", pin.framework, `-Wl,-rpath,${frameworks}`],
  }
}

/**
 * Checks each library that build-android.mjs recorded, as the build did: its exports, the
 * libraries it needs, its segments' alignment. Returns what the NDK's tools read.
 */
function checkAndroidLibraries() {
  const record = path.join(pkg, "dist", `${pin.framework}.android.json`)
  if (!existsSync(record))
    throw new Error(`No built Android library: run build:android ${pin.name} first`)
  const { barretenberg, abis } = JSON.parse(readFileSync(record, "utf8"))
  if (barretenberg !== pin.barretenberg.commit)
    throw new Error(
      `The built libraries are of another commit: run build:android ${pin.name} again`,
    )
  return Object.entries(abis).map(([abi, built]) => {
    const library = path.join(pkg, "dist/android", abi, `lib${pin.library}.so`)
    if (sha256(library) !== built.sha256)
      throw new Error(`${library} is not the build that ${record} records`)
    return { abi, minimumApi: built.minimumApi, ...checkShared(pin, library, built.minimumApi) }
  })
}

const androidChecks = android ? checkAndroidLibraries() : []
const driver = path.join(out, "prove")

/** Builds the test driver on the Mac or for its simulator, and returns how to launch it. */
function appleDriver() {
  const { minOs, link } = simulator ? simulatorFramework() : macLibrary()
  xcode(slice, minOs, "clang", [
    path.join(pkg, "test/prove.c"),
    `-I${out}`,
    `-DZKM_PROVE=${pin.symbol}`,
    ...link,
    "-o",
    driver,
  ])
  return simulator
    ? ["xcrun", "simctl", "spawn", process.env.SIMULATOR || "booted"]
    : ["/usr/bin/time", "-l"]
}

/**
 * Builds the test driver on Linux, linked to a library linked as build-android.mjs links one,
 * and returns how to launch it: under test/measure.c, which Zig compiles for Linux too.
 */
function linuxDriver() {
  const { library, target, env } = linkShared(pin, slice, out)
  const zig = (source, output, args) =>
    run("zig", ["cc", "-target", target, source, ...args, "-o", output], { env })
  zig(path.join(pkg, "test/prove.c"), driver, [
    `-I${out}`,
    `-DZKM_PROVE=${pin.symbol}`,
    library,
    "-Wl,-rpath,$ORIGIN",
  ])
  const measure = path.join(out, "measure")
  zig(path.join(pkg, "test/measure.c"), measure, [])
  return [measure]
}

const launch = android ? linuxDriver() : appleDriver()
// Low memory mode's files go to TMPDIR. On Linux the test points it at a folder on this disk,
// which the measured fall in free space counts, as an app points it at its own storage.
const tmp = path.join(out, "tmp")
if (android) mkdirSync(tmp, { recursive: true })
const prove = (steps, dir, low) => {
  const proved = spawnSync(launch[0], [...launch.slice(1), driver, steps, dir, crs, low], {
    encoding: "utf8",
    maxBuffer: 1 << 26,
    ...(android && { env: { ...process.env, TMPDIR: tmp } }),
  })
  if (proved.status !== 0)
    throw new Error(`${steps} did not prove (low memory ${low}):\n${proved.stderr}`)
  return proved.stderr
}

const MODES = [
  { mode: "normal", low: "0" },
  { mode: "low-memory", low: "1" },
]

const results = []
for (const flow of flows) {
  const steps = stepsOf(flow)
  // A Chonk proof verifies against the key of its last step, the hiding kernel. The proof only
  // counts for this Aztec version when that key is one the version's protocol circuits publish.
  const key = unpack(readFileSync(steps)).at(-1).vk
  const kernel = Object.entries(pin.parity.hidingKernelVks).find(([, hash]) => hash === digest(key))
  if (!kernel) throw new Error(`${flow} ends in a hiding kernel Aztec ${pin.aztecVersion} lacks`)

  for (const { mode, low } of MODES) {
    const dir = path.join(out, "proofs", flow, mode)
    mkdirSync(dir, { recursive: true })
    const vk = path.join(dir, "vk")
    writeFileSync(vk, key)

    // A proof that needs more of the CRS than the folder holds fetches it first, which would
    // count against its time. So a measured proof runs twice.
    if (!simulator) prove(steps, dir, low)
    // `time` reports after barretenberg's log, on the same stream.
    const log = prove(steps, dir, low)
    const measured = (pattern) => Number(pattern.exec(log)[1])

    const proof = path.join(dir, "proof")
    if (!verifies(proof, vk)) throw new Error(`bb ${version} rejects ${flow} (${mode})`)

    // A check that passes on anything proves nothing: one flipped bit must fail.
    const bad = readFileSync(proof)
    bad[bad.length >> 1] ^= 1
    writeFileSync(`${proof}.bad`, bad)
    if (verifies(`${proof}.bad`, vk))
      throw new Error(`bb ${version} accepts a corrupted proof of ${flow}`)

    // The compressed form must be the one the release's own bb derives from the same proof.
    const stats = path.join(dir, "bb-stats")
    run(bb, ["proof_stats", "--scheme", "chonk", "-p", proof, "-o", stats], { stdio: "ignore" })
    if (!readFileSync(`${stats}.bin`).equals(readFileSync(`${proof}.compressed`)))
      throw new Error(`${flow} (${mode}): proof.compressed differs from bb's compression`)

    const megabytes = (pattern) => Math.round(measured(pattern) / 2 ** 20)
    const fromKb = (pattern) => Math.round(measured(pattern) / 2 ** 10)
    results.push({
      flow,
      kernel: kernel[0],
      mode,
      ...(simulator
        ? {}
        : android
        ? {
            seconds: measured(/^([\d.]+) real$/m),
            cpuSeconds: measured(/^([\d.]+) cpu$/m),
            // Anonymous pages are Linux's nearest number to iOS's footprint. Resident size also
            // counts the pages of mapped files, and the disk the files take.
            anonymousMb: fromKb(/^(\d+) peak anonymous kB$/m),
            residentMb: fromKb(/^(\d+) peak resident kB$/m),
            diskMb: fromKb(/^(\d+) peak disk kB$/m),
          }
        : {
            seconds: measured(/^\s*([\d.]+) real/m),
            // The footprint is what iOS limits an app by. Resident size also counts mapped files.
            footprintMb: megabytes(/^\s*(\d+)\s+peak memory footprint/m),
            residentMb: megabytes(/^\s*(\d+)\s+maximum resident set size/m),
          }),
    })
  }
}

console.table(results)
for (const { abi, minimumApi, exported, needed, alignments } of androidChecks)
  console.log(
    `${abi} (API ${minimumApi}+) exports ${exported.join(", ")}, needs ${needed.join(
      " and ",
    )}, and aligns its load segments to ${alignments.join(", ")}`,
  )
writeFileSync(
  path.join(out, "parity.json"),
  `${JSON.stringify(
    {
      aztecVersion: version,
      barretenberg: pin.barretenberg.commit,
      slice,
      results,
      ...(android && { android: androidChecks }),
    },
    null,
    2,
  )}\n`,
)
console.log(
  `bb ${version} verifies all ${
    results.length
  } ${slice} proofs of barretenberg ${pin.barretenberg.commit.slice(0, 10)}`,
)
