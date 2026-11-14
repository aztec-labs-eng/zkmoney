#!/usr/bin/env node
// The parity test of one pin, with no phone: builds the prover's entry point for this Mac, proves
// barretenberg's own pinned transactions with it in normal and low memory mode, and checks each
// proof with the `bb` that the Aztec release ships. Prints time and peak memory per proof.
//
// Usage: pnpm test:parity <pin> [--simulator] [flow...]     (no flow: every pinned transaction)
//   --simulator  prove with the simulator framework that build.mjs made, in an iOS simulator.
//                Nothing is measured there.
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
  digest,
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
const [pinName, ...only] = process.argv.slice(2).filter((arg) => arg !== "--simulator")
if (!pinName) {
  console.error("usage: pnpm test:parity <pin> [--simulator] [flow...]")
  process.exit(2)
}
const pin = loadPin(pinName)
const slice = simulator ? "ios-arm64-simulator" : "macos-arm64"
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

const bb = path.join(unpackPinned(pin.parity.verifier, "verifier"), "bb")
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

const { minOs, link } = simulator ? simulatorFramework() : macLibrary()
const driver = path.join(out, "prove")
xcode(slice, minOs, "clang", [
  path.join(pkg, "test/prove.c"),
  `-I${out}`,
  `-DZKM_PROVE=${pin.symbol}`,
  ...link,
  "-o",
  driver,
])
const launch = simulator
  ? ["xcrun", "simctl", "spawn", process.env.SIMULATOR || "booted"]
  : ["/usr/bin/time", "-l"]
const prove = (steps, dir, low) => {
  const proved = spawnSync(launch[0], [...launch.slice(1), driver, steps, dir, crs, low], {
    encoding: "utf8",
    maxBuffer: 1 << 26,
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
    results.push({
      flow,
      kernel: kernel[0],
      mode,
      ...(simulator
        ? {}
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
writeFileSync(
  path.join(out, "parity.json"),
  `${JSON.stringify(
    { aztecVersion: version, barretenberg: pin.barretenberg.commit, slice, results },
    null,
    2,
  )}\n`,
)
console.log(
  `bb ${version} verifies all ${
    results.length
  } ${slice} proofs of barretenberg ${pin.barretenberg.commit.slice(0, 10)}`,
)
