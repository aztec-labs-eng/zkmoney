// Shared steps of the native prover build: the pin, its tools, barretenberg's source and CMake
// build, and the link of one slice.
//
// Env:
//   OBSIDION_BUILD_CACHE  cache root (default ~/.cache/obsidion-wallet). The build cannot run
//                         without a cache, so it refuses the "off" that bootstrap accepts.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

export const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

/** The repository root. A relative path in the environment is read from here, as bootstrap does. */
export const root = path.resolve(pkg, "../..")

// Refused on load, before a script downloads anything.
if (process.platform !== "darwin" || process.arch !== "arm64")
  throw new Error("The native prover builds and tests on an Apple silicon Mac with Xcode")

if (process.env.OBSIDION_BUILD_CACHE === "off")
  throw new Error("The native prover needs a build cache: unset OBSIDION_BUILD_CACHE=off")
export const cache = path.resolve(
  root,
  process.env.OBSIDION_BUILD_CACHE || path.join(homedir(), ".cache/obsidion-wallet"),
  "mobile-prover",
)

export const IOS_SLICES = ["ios-arm64", "ios-arm64-simulator"]

// The macOS slice exists for the parity test and ships nowhere. Like the iOS presets, it builds
// without the server-side subsystems and the AVM transpiler.
const SLICES = {
  "ios-arm64": {
    preset: "arm64-ios",
    sdk: "iphoneos",
    platform: "iPhoneOS",
    triple: (minOs) => `arm64-apple-ios${minOs}`,
  },
  "ios-arm64-simulator": {
    preset: "arm64-ios-sim",
    sdk: "iphonesimulator",
    platform: "iPhoneSimulator",
    triple: (minOs) => `arm64-apple-ios${minOs}-simulator`,
  },
  "macos-arm64": {
    preset: "arm64-macos",
    sdk: "macosx",
    cmakeArgs: ["-DBB_LITE=ON", "-DAVM_TRANSPILER_LIB="],
  },
}

/** The name a framework's Info.plist gives a slice's platform. */
export const platformOf = (slice) => SLICES[slice].platform

export const digest = (data) => createHash("sha256").update(data).digest("hex")
export const sha256 = (file) => digest(readFileSync(file))

export const run = (cmd, args, options = {}) => {
  console.error(`> ${cmd} ${args.join(" ")}`)
  return execFileSync(cmd, args, { stdio: "inherit", ...options })
}
export const read = (cmd, args, options = {}) =>
  execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 30, ...options }).trim()

/** Runs one of Xcode's tools for a slice's SDK and, on iOS, its deployment target. */
export const xcode = (slice, minOs, tool, args) => {
  const { sdk, triple } = SLICES[slice]
  const target = triple ? ["-target", triple(minOs)] : []
  return run("xcrun", ["--sdk", sdk, tool, ...target, ...args])
}

/** The pin of one Aztec version, with the names every artifact of that version carries. */
export function loadPin(name) {
  const file = path.join(pkg, "pins", `${name}.json`)
  if (!existsSync(file)) {
    const known = readdirSync(path.join(pkg, "pins")).map((f) => path.basename(f, ".json"))
    throw new Error(`No pin "${name}". Known pins: ${known.join(", ")}`)
  }
  const pin = JSON.parse(readFileSync(file, "utf8"))
  const major = pin.aztecVersion.split(".")[0]
  return { ...pin, name, framework: `ZkmProverV${major}`, symbol: `zkm_prove_v${major}` }
}

/** Downloads a pinned archive once and unpacks it, unless its sha256 differs from the pin's. */
export function unpackPinned({ url, sha256: expected }, kind) {
  const dir = path.join(cache, kind, expected.slice(0, 16))
  if (existsSync(dir)) return dir
  mkdirSync(path.dirname(dir), { recursive: true })
  const archive = `${dir}.download`
  run("curl", ["-fsSL", "--retry", "3", "-o", archive, url])
  const actual = sha256(archive)
  if (actual !== expected) {
    rmSync(archive)
    throw new Error(`${url} has sha256 ${actual}, the pin says ${expected}`)
  }
  // The folder appears only once it is whole, so an interrupted run leaves nothing to trust.
  const tmp = `${dir}.tmp`
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(tmp)
  run("tar", ["-xf", archive, "-C", tmp])
  renameSync(tmp, dir)
  rmSync(archive)
  return dir
}

/** The executable of that name in an unpacked tool. Archives also hold data files of the name. */
const findExecutable = (dir, name) => {
  for (const entry of readdirSync(dir).sort()) {
    const full = path.join(dir, entry)
    const stat = statSync(full)
    if (stat.isFile() && entry === name && stat.mode & 0o111) return full
    const found = stat.isDirectory() && findExecutable(full, name)
    if (found) return found
  }
  return undefined
}

/** The environment barretenberg builds in: the pinned Zig, CMake and Ninja in front of PATH. */
function toolEnv(pin) {
  const dirs = Object.entries(pin.tools).map(([tool, asset]) =>
    path.dirname(findExecutable(unpackPinned(asset, "tools"), tool)),
  )
  // Barretenberg's generators format their output with clang-format-20, by that name. Only the
  // layout of generated headers depends on it, so Xcode's clang-format answers to the name.
  const shims = path.join(cache, "shims")
  const shim = path.join(shims, "clang-format-20")
  if (!existsSync(shim)) {
    mkdirSync(shims, { recursive: true })
    writeFileSync(shim, '#!/bin/sh\nexec xcrun clang-format "$@"\n')
    chmodSync(shim, 0o755)
  }
  return { ...process.env, PATH: [...dirs, shims, process.env.PATH].join(path.delimiter) }
}

// What barretenberg's build reads outside barretenberg/cpp: the IPC runtime's headers and the two
// generators of its constants and API headers.
const SOURCE_DIRS = [
  "barretenberg/cpp",
  "ipc-runtime",
  "ipc-codegen",
  "protocol",
  "noir-projects/fnd/noir-protocol-circuits/crates/types/src",
]

/** A checkout of the pinned commit, limited to what barretenberg builds from. */
function checkoutSource(pin) {
  const { repo, commit } = pin.barretenberg
  const dir = path.join(cache, "src", commit)
  if (!existsSync(dir)) {
    // Renamed into place when whole, so a failed fetch is tried again on the next run.
    const tmp = `${dir}.tmp`
    rmSync(tmp, { recursive: true, force: true })
    mkdirSync(tmp, { recursive: true })
    const git = (...args) => run("git", ["-C", tmp, ...args])
    git("init", "--quiet")
    git("remote", "add", "origin", repo)
    git("sparse-checkout", "set", "--cone", ...SOURCE_DIRS)
    git("fetch", "--quiet", "--depth", "1", "--filter=blob:none", "origin", commit)
    git("checkout", "--quiet", "FETCH_HEAD")
    renameSync(tmp, dir)
  }
  if (read("git", ["-C", dir, "rev-parse", "HEAD"]) !== commit)
    throw new Error(`${dir} is not at the pinned commit ${commit}`)
  // Barretenberg compiles every source file it finds, so an untracked one counts as a change.
  if (read("git", ["-C", dir, "status", "--porcelain"]))
    throw new Error(`${dir} has local changes: the prover builds from the pinned commit as it is`)
  return path.join(dir, "barretenberg/cpp")
}

/**
 * Builds barretenberg's static library and its command-line API objects for one slice, with
 * barretenberg's own preset. Returns what the link needs.
 */
function buildBarretenberg(pin, slice) {
  const { preset, platform, cmakeArgs = [] } = SLICES[slice]
  const env = toolEnv(pin)
  const cpp = checkoutSource(pin)
  const build = path.join(cpp, `build-${preset}`)
  const compiler = JSON.parse(
    readFileSync(path.join(cpp, "CMakePresets.json"), "utf8"),
  ).configurePresets.find((p) => p.name === preset).environment.CXX

  // The iOS presets read the SDK's headers from a folder inside the source, which upstream's CI
  // fills with a download. A link to Xcode's SDK stands in. An Xcode update moves the SDK, so
  // every run points the link again.
  const sdkDir = /-isystem \$\{sourceDir\}\/(ios-sdk\/[^/]+\.sdk)/.exec(compiler)?.[1]
  if (sdkDir) {
    const link = path.join(cpp, sdkDir)
    mkdirSync(path.dirname(link), { recursive: true })
    rmSync(link, { force: true })
    symlinkSync(read("xcrun", ["--sdk", "iphoneos", "--show-sdk-path"]), link)
  }

  // The preset's minimum is what barretenberg compiles for. The pin can name a later one, which
  // Xcode's link then applies.
  const presetMin = /-mios-version-min=([\d.]+)/.exec(compiler)?.[1]
  if (platform && !presetMin) throw new Error(`Preset ${preset} names no minimum iOS version`)
  const minOs = platform ? pin.minimumIos ?? presetMin : undefined
  if (platform && older(minOs, presetMin))
    throw new Error(`The pin's minimum, iOS ${minOs}, is below preset ${preset}'s ${presetMin}`)

  // CMake's cache keeps the tools' paths and the configure arguments, so a change to either
  // needs a new build folder.
  const stamp = path.join(build, ".zkm-configured")
  const configured = JSON.stringify([cmakeArgs, pin.tools])
  if (!existsSync(stamp) || readFileSync(stamp, "utf8") !== configured) {
    rmSync(build, { recursive: true, force: true })
    run("cmake", ["--preset", preset, ...cmakeArgs], { cwd: cpp, env })
    writeFileSync(stamp, configured)
  }
  run("cmake", ["--build", build, "--target", "bb-external", "api_objects"], { cwd: cpp, env })

  // Ninja knows every command of the configured build: which objects make up the command-line
  // API, which sources make up libdeflate, and how the Chonk API's own file is compiled.
  const commands = JSON.parse(read("ninja", ["-C", build, "-t", "compdb"], { env }))
  const commandsOf = (target) => commands.filter((c) => c.output.includes(`/${target}.dir/`))
  return {
    env,
    minOs,
    library: path.join(build, "lib/libbb-external.a"),
    apiObjects: commandsOf("api_objects").map((c) => path.join(build, c.output)),
    deflateSources: commandsOf("libdeflate_static").map((c) => c.file),
    chonkApi: commandsOf("api_objects").find((c) => c.file.endsWith("/api_chonk.cpp")),
  }
}

const quote = (text) => `'${text.replaceAll("'", `'\\''`)}'`

/** Whether version `a` comes before version `b`. */
const older = (a, b) => a.localeCompare(b, undefined, { numeric: true }) < 0

// A slice loads only where the system's libc++ has every symbol it imports. Nothing else checks
// that: Zig compiles against its own libc++ headers, which assume the libc++ of their own release
// whatever the minimum, and the linker accepts any symbol of the current SDK. These are the libc++
// features that the SDK's __configuration/availability.h dates after iOS 16.3, up to the LLVM 20
// of Zig 0.15, each with the iOS that first has it.
const LIBCXX_SINCE = [
  [/St3__13pmr/, "17.0"],
  [/___cxa_init_primary_exception/, "18.0"],
  [/__is_posix_terminal|__get_ostream_file/, "18.0"],
  [/St3__16chrono.*(tzdb|_zone|remote_version)/, "18.4"],
  [/St3__1(17bad_function_call|19bad_expected_access)/, "18.4"],
  [/__from_chars_floating_point/, "26.0"],
]

/**
 * Links one slice's dynamic library into `out`, with only the entry point exported. Zig compiles
 * the wrapper, with the command barretenberg's build uses for its own Chonk API file, so both
 * sides of the call agree on every flag. Xcode links, because Zig cannot link for iOS.
 */
export function linkSlice(pin, slice, installName, out) {
  const bb = buildBarretenberg(pin, slice)
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const archive = (name, objects) => {
    const file = path.join(out, name)
    run("xcrun", ["libtool", "-static", "-o", file, ...objects])
    return file
  }

  const header = path.join(out, "zkm_prover.h")
  writeFileSync(
    header,
    readFileSync(path.join(pkg, "src/zkm_prover.h.in"), "utf8")
      .replaceAll("@ZKM_PROVE@", pin.symbol)
      .replaceAll("@AZTEC_VERSION@", pin.aztecVersion),
  )

  const object = path.join(out, "zkm_prover.o")
  const compile = bb.chonkApi.command
    .replaceAll(bb.chonkApi.output, quote(object))
    .replaceAll(bb.chonkApi.file, quote(path.join(pkg, "src/zkm_prover.cpp")))
  run("sh", ["-c", `${compile} -I${quote(out)} -DZKM_PROVE=${pin.symbol}`], {
    cwd: bb.chonkApi.directory,
    env: bb.env,
  })

  // bb-external leaves libdeflate, which unpacks the steps, to whoever links it. Zig fails on it
  // for the simulator, so Xcode compiles the sources barretenberg's build fetched.
  const deflate = archive(
    "libdeflate.a",
    bb.deflateSources.map((source, index) => {
      const compiled = path.join(out, `deflate-${index}.o`)
      const include = `-I${source.slice(0, source.lastIndexOf("/lib/"))}`
      xcode(slice, bb.minOs, "clang", ["-O2", "-c", include, source, "-o", compiled])
      return compiled
    }),
  )
  // An archive, so the link takes the Chonk API and leaves the other commands out.
  const api = archive("libbb-api.a", bb.apiObjects)

  const library = path.join(out, path.basename(installName))
  xcode(slice, bb.minOs, "clang++", [
    "-dynamiclib",
    "-o",
    library,
    object,
    api,
    bb.library,
    deflate,
    `-Wl,-exported_symbol,_${pin.symbol}`,
    "-Wl,-dead_strip",
    `-Wl,-install_name,${installName}`,
  ])

  const exported = read("xcrun", ["nm", "-gU", library])
    .split("\n")
    .map((line) => line.split(" ").pop())
  if (exported.length !== 1 || exported[0] !== `_${pin.symbol}`)
    throw new Error(`${library} exports ${exported.join(", ")}, not only _${pin.symbol}`)

  if (bb.minOs) {
    const imported = read("xcrun", ["nm", "-u", library]).split("\n")
    for (const [feature, since] of LIBCXX_SINCE) {
      const symbol = older(bb.minOs, since) && imported.find((name) => feature.test(name))
      if (symbol)
        throw new Error(
          `${library} imports ${symbol}, which iOS has from ${since}, and its minimum is iOS ${bb.minOs}: set minimumIos in the pin`,
        )
    }
  }
  return { library, header, minOs: bb.minOs }
}
