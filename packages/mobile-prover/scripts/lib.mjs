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
  cpSync,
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

/** The machine this runs on, by the name the pin gives its tools. */
export const host = `${process.platform}-${process.arch}`

// Refused on load, before a script downloads anything.
if (host !== "darwin-arm64" && host !== "linux-x64")
  throw new Error(
    "The native prover builds on an Apple silicon Mac with Xcode, or for Android also on Linux x86_64",
  )

if (process.env.OBSIDION_BUILD_CACHE === "off")
  throw new Error("The native prover needs a build cache: unset OBSIDION_BUILD_CACHE=off")
export const cache = path.resolve(
  root,
  process.env.OBSIDION_BUILD_CACHE || path.join(homedir(), ".cache/obsidion-wallet"),
  "mobile-prover",
)

export const IOS_SLICES = ["ios-arm64", "ios-arm64-simulator"]
export const ANDROID_SLICES = ["android-arm64-v8a", "android-x86_64"]

// The macOS and Linux slices exist for the parity tests and ship nowhere. Like the iOS and Android
// presets, they build without the server-side subsystems and the AVM transpiler.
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
  "android-arm64-v8a": { preset: "arm64-android", abi: "arm64-v8a" },
  "android-x86_64": { preset: "x86_64-android", abi: "x86_64" },
  "linux-x64": {
    preset: "amd64-linux",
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
  const framework = `ZkmProverV${major}`
  // The C entry points: prove, and the step and finish that stream a proof's steps as the PXE
  // makes them.
  const symbol = `zkm_prove_v${major}`
  const streamStep = `zkm_stream_step_v${major}`
  const streamFinish = `zkm_stream_finish_v${major}`
  // The JNI names of the app's money.zk.walletengine.ZkmProverV<major> prove, step and finish.
  const jni = `Java_money_zk_walletengine_${framework}_prove`
  const jniStep = `Java_money_zk_walletengine_${framework}_step`
  const jniFinish = `Java_money_zk_walletengine_${framework}_finish`
  return {
    ...pin,
    name,
    framework,
    symbol,
    streamStep,
    streamFinish,
    // What Android's System.loadLibrary takes.
    library: `zkm_prover_v${major}`,
    jni,
    jniStep,
    jniFinish,
    // The only symbols each library exports. Android's also exports the C prove, which the
    // parity test's Linux driver calls.
    appleExports: [symbol, streamStep, streamFinish],
    androidExports: [symbol, jni, jniStep, jniFinish],
    // The app's CRS folder, which the prover reads before it downloads what it lacks.
    crsFolder: `zkm-prover-v${major}-crs`,
  }
}

/**
 * Downloads a pinned file to `file`, unless its sha256 differs from the pin's. A file already there
 * is kept only when its sha256 matches, since phones read the bundled CRS unchecked.
 */
function fetchPinned(url, expected, file, curlArgs = []) {
  if (existsSync(file) && sha256(file) === expected) return file
  mkdirSync(path.dirname(file), { recursive: true })
  const download = `${file}.download`
  run("curl", ["-fsSL", "--retry", "3", ...curlArgs, "-o", download, url])
  const actual = sha256(download)
  if (actual !== expected) {
    rmSync(download)
    throw new Error(`${url} has sha256 ${actual}, the pin says ${expected}`)
  }
  renameSync(download, file)
  return file
}

/**
 * Writes the pin's first BN254 CRS points to dist/<crsFolder>/bn254_g1_compressed.dat, the file
 * barretenberg reads before it downloads, so the app's first proof downloads none.
 */
export function bundleCrs(pin, dist) {
  const { url, points, sha256: expected } = pin.crs
  const bytes = points * 32
  // A server that ignores the range sends the whole 3 GB file, which --max-filesize refuses.
  const file = fetchPinned(
    url,
    expected,
    path.join(cache, "crs-seed", `${expected.slice(0, 16)}.dat`),
    ["-r", `0-${bytes - 1}`, "--max-filesize", `${bytes}`],
  )
  const shipped = path.join(dist, pin.crsFolder, "bn254_g1_compressed.dat")
  mkdirSync(path.dirname(shipped), { recursive: true })
  cpSync(file, shipped)
}

/** Downloads a pinned archive once and unpacks it, unless its sha256 differs from the pin's. */
export function unpackPinned({ url, sha256: expected }, kind) {
  const dir = path.join(cache, kind, expected.slice(0, 16))
  if (existsSync(dir)) return dir
  const archive = fetchPinned(url, expected, `${dir}.archive`)
  // The folder appears only once it is whole, so an interrupted run leaves nothing to trust.
  const tmp = `${dir}.tmp`
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(tmp)
  // GNU tar reads no zip, and the NDK and Ninja ship for Linux as nothing else.
  if (process.platform === "linux" && url.endsWith(".zip")) run("unzip", ["-q", archive, "-d", tmp])
  else run("tar", ["-xf", archive, "-C", tmp])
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

/** The pinned tools of this host. */
const hostTools = (pin) => {
  const tools = pin.tools[host]
  if (!tools) throw new Error(`Pin ${pin.name} has no tools for ${host}`)
  return tools
}

/** The environment barretenberg builds in: the pinned Zig, CMake and Ninja in front of PATH. */
function toolEnv(pin) {
  const dirs = Object.entries(hostTools(pin)).map(([tool, asset]) =>
    path.dirname(findExecutable(unpackPinned(asset, "tools"), tool)),
  )
  // Barretenberg's generators format their output with clang-format-20, by that name. Only the
  // layout of generated headers depends on it, so Xcode's clang-format answers to the name. Linux
  // has no clang-format to hand, so there the header keeps the generator's layout.
  const shims = path.join(cache, "shims")
  const shim = path.join(shims, "clang-format-20")
  if (!existsSync(shim)) {
    mkdirSync(shims, { recursive: true })
    writeFileSync(
      shim,
      host === "darwin-arm64" ? '#!/bin/sh\nexec xcrun clang-format "$@"\n' : "#!/bin/sh\nexit 0\n",
    )
    chmodSync(shim, 0o755)
  }
  return { ...process.env, PATH: [...dirs, shims, process.env.PATH].join(path.delimiter) }
}

/** The pinned NDK of this host: its LLVM toolchain, its sysroot and its version. */
export function androidNdk(pin) {
  const asset = pin.ndk?.[host]
  if (!asset) throw new Error(`Pin ${pin.name} has no Android NDK for ${host}`)
  const unpacked = unpackPinned(asset, "ndk")
  const [root] = readdirSync(unpacked).map((entry) => path.join(unpacked, entry))
  const prebuilt = path.join(root, "toolchains/llvm/prebuilt")
  const toolchain = path.join(prebuilt, readdirSync(prebuilt)[0])
  return {
    bin: path.join(toolchain, "bin"),
    sysroot: path.join(toolchain, "sysroot"),
    version: /^Pkg\.Revision\s*=\s*(\S+)/m.exec(
      readFileSync(path.join(root, "source.properties"), "utf8"),
    )[1],
  }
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
  const { preset: upstream, platform, abi, sdk, cmakeArgs = [] } = SLICES[slice]
  const env = toolEnv(pin)
  const cpp = checkoutSource(pin)
  const presets = JSON.parse(readFileSync(path.join(cpp, "CMakePresets.json"), "utf8"))
  const environmentOf = (name) => presets.configurePresets.find((p) => p.name === name).environment
  const compiler = environmentOf(upstream).CXX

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
  if (platform && !presetMin) throw new Error(`Preset ${upstream} names no minimum iOS version`)
  const minOs = platform ? pin.minimumIos ?? presetMin : undefined
  if (platform && older(minOs, presetMin))
    throw new Error(`The pin's minimum, iOS ${minOs}, is below preset ${upstream}'s ${presetMin}`)

  // The Android presets read the NDK's headers from a folder inside the source, which upstream's
  // CI fills with a download. A link to the pinned NDK's headers stands in. Barretenberg's git
  // ignores that folder, but not a link in its place.
  const ndk = abi && androidNdk(pin)
  if (ndk) {
    const sysrootDir = /-isystem \$\{sourceDir\}\/([^/\s]+)\/usr\/include\s/.exec(compiler)?.[1]
    if (!sysrootDir) throw new Error(`Preset ${upstream} names no Android sysroot`)
    const link = path.join(cpp, sysrootDir, "usr")
    mkdirSync(path.dirname(link), { recursive: true })
    rmSync(link, { force: true })
    symlinkSync(path.join(ndk.sysroot, "usr"), link)
  }

  // The Android presets compile for Zig's default API level, 29, at which thread-local variables
  // take an ELF TLS segment that Android loads from API 29 only. So a preset of barretenberg's
  // user presets file, which its git ignores, inherits each Android preset and names the pin's
  // level in the target instead: below 29, Zig emulates thread-local storage.
  const minApi = abi && pin.minimumAndroidApi
  const atLevel = (command) => {
    const leveled = command.replace(/(-target \S+-linux-android)(?=\s)/, `$1.${minApi}`)
    if (leveled === command) throw new Error(`Preset ${upstream} names no Android target`)
    return leveled
  }
  const preset = abi ? `${upstream}-api${minApi}` : upstream
  if (abi)
    writeFileSync(
      path.join(cpp, "CMakeUserPresets.json"),
      `${JSON.stringify(
        {
          version: presets.version,
          configurePresets: ANDROID_SLICES.map((android) => {
            const name = SLICES[android].preset
            const { CC, CXX } = environmentOf(name)
            return {
              name: `${name}-api${minApi}`,
              inherits: name,
              environment: { CC: atLevel(CC), CXX: atLevel(CXX) },
            }
          }),
        },
        null,
        2,
      )}\n`,
    )
  const build = path.join(cpp, `build-${preset}`)

  // CMake's cache keeps the tools' paths and the configure arguments, so a change to either
  // needs a new build folder. Ninja does not notice a new NDK behind the sysroot's link either.
  const stamp = path.join(build, ".zkm-configured")
  const configured = JSON.stringify(
    ndk ? [cmakeArgs, hostTools(pin), pin.ndk[host]] : [cmakeArgs, hostTools(pin)],
  )
  if (!existsSync(stamp) || readFileSync(stamp, "utf8") !== configured) {
    rmSync(build, { recursive: true, force: true })
    run("cmake", ["--preset", preset, ...cmakeArgs], { cwd: cpp, env })
    writeFileSync(stamp, configured)
  }
  // Xcode compiles libdeflate for the Apple slices (linkSlice). Elsewhere Zig builds it, as
  // barretenberg's build defines it.
  const targets = ["bb-external", "api_objects", ...(sdk ? [] : ["libdeflate_static"])]
  run("cmake", ["--build", build, "--target", ...targets], { cwd: cpp, env })

  // Ninja knows every command of the configured build: which objects make up the command-line
  // API, which sources make up libdeflate, and how the Chonk API's own file is compiled.
  const commands = JSON.parse(read("ninja", ["-C", build, "-t", "compdb"], { env }))
  const commandsOf = (target) => commands.filter((c) => c.output.includes(`/${target}.dir/`))
  return {
    env,
    minOs,
    minApi,
    target: /-target (\S+)/.exec(abi ? atLevel(compiler) : compiler)?.[1],
    library: path.join(build, "lib/libbb-external.a"),
    deflate: path.join(build, "_deps/libdeflate-build/libdeflate.a"),
    apiObjects: commandsOf("api_objects").map((c) => path.join(build, c.output)),
    deflateSources: commandsOf("libdeflate_static").map((c) => c.file),
    chonkApi: commandsOf("api_objects").find((c) => c.file.endsWith("/api_chonk.cpp")),
  }
}

const quote = (text) => `'${text.replaceAll("'", `'\\''`)}'`

/** Writes the wrapper's header, with the pin's symbols, into `out`. */
function writeHeader(pin, out) {
  const header = path.join(out, "zkm_prover.h")
  writeFileSync(
    header,
    readFileSync(path.join(pkg, "src/zkm_prover.h.in"), "utf8")
      .replaceAll("@ZKM_PROVE@", pin.symbol)
      .replaceAll("@ZKM_STREAM_STEP@", pin.streamStep)
      .replaceAll("@ZKM_STREAM_FINISH@", pin.streamFinish)
      .replaceAll("@AZTEC_VERSION@", pin.aztecVersion),
  )
  return header
}

/**
 * Compiles one of the wrapper's sources into `out` with the command barretenberg's build uses for
 * its own Chonk API file, so both sides of the call agree on every flag.
 */
function compileWrapper(pin, bb, out, source, defines = []) {
  const object = path.join(out, `${path.basename(source, ".cpp")}.o`)
  const compile = bb.chonkApi.command
    .replaceAll(bb.chonkApi.output, quote(object))
    .replaceAll(bb.chonkApi.file, quote(path.join(pkg, "src", source)))
  const flags = [
    `-I${quote(out)}`,
    `-DZKM_PROVE=${pin.symbol}`,
    `-DZKM_STREAM_STEP=${pin.streamStep}`,
    `-DZKM_STREAM_FINISH=${pin.streamFinish}`,
    ...defines,
  ].join(" ")
  run("sh", ["-c", `${compile} ${flags}`], { cwd: bb.chonkApi.directory, env: bb.env })
  return object
}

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
 * Links one slice's dynamic library into `out`, with only the entry points exported. Zig compiles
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

  const header = writeHeader(pin, out)
  const object = compileWrapper(pin, bb, out, "zkm_prover.cpp", pin.metal ? ["-DZKM_METAL"] : [])
  // A pin with `metal` has barretenberg's MSM offload seam, so the GPU takes a share of each
  // commitment. Zig compiles the glue to barretenberg like the wrapper. Xcode compiles the
  // Objective-C++ host, which shares only C types with barretenberg.
  const metal = pin.metal
    ? [compileWrapper(pin, bb, out, "metal/metal_offload.cpp"), path.join(out, "metal_msm.o")]
    : []
  if (pin.metal)
    xcode(slice, bb.minOs, "clang++", [
      "-std=c++20",
      "-O2",
      "-fobjc-arc",
      "-c",
      path.join(pkg, "src/metal/metal_msm.mm"),
      "-o",
      metal[1],
    ])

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
    ...metal,
    api,
    bb.library,
    deflate,
    ...(pin.metal ? ["-framework", "Metal", "-framework", "Foundation"] : []),
    ...pin.appleExports.map((name) => `-Wl,-exported_symbol,_${name}`),
    "-Wl,-dead_strip",
    `-Wl,-install_name,${installName}`,
  ])

  const exported = read("xcrun", ["nm", "-gU", library])
    .split("\n")
    .map((line) => line.split(" ").pop())
    .sort()
  const expected = pin.appleExports.map((name) => `_${name}`).sort()
  if (exported.join() !== expected.join())
    throw new Error(`${library} exports ${exported.join(", ")}, not only ${expected.join(", ")}`)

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

// What an Android library may need: the NDK's system libraries, which every Android has.
const ANDROID_SYSTEM_LIBRARIES = ["libc.so", "libm.so", "libdl.so", "liblog.so", "libandroid.so"]

// The page size Android 15 and later may run with, which Google Play requires of every library's
// segments.
const PAGE = 0x4000n

/**
 * Checks a shared library that linkShared made, with the NDK's tools, and throws on the first
 * fault: it must export the pin's Android entry points and nothing else. An Android library must also need
 * no library but Android's system ones, align its segments for 16 KB pages, have no text
 * relocations, and have no ELF TLS segment below API 29. Returns what it read.
 */
export function checkShared(pin, library, minApi) {
  const { bin } = androidNdk(pin)
  const tool = (name, args) => read(path.join(bin, name), [...args, library])
  const fail = (fault) => {
    throw new Error(`${library} ${fault}`)
  }

  const exported = tool("llvm-nm", ["--dynamic", "--defined-only", "--format=just-symbols"])
    .split("\n")
    .filter(Boolean)
    .sort()
  const expected = [...pin.androidExports].sort()
  if (exported.join() !== expected.join())
    fail(`exports ${exported.join(", ")}, not only ${expected.join(", ")}`)
  if (!minApi) return { exported }

  const dynamic = tool("llvm-readelf", ["--dynamic"])
  const needed = [...dynamic.matchAll(/\(NEEDED\)\s+Shared library: \[([^\]]+)\]/g)].map(
    (m) => m[1],
  )
  const foreign = needed.filter((name) => !ANDROID_SYSTEM_LIBRARIES.includes(name))
  if (foreign.length > 0) fail(`needs ${foreign.join(", ")}, which Android does not have`)
  if (/\bTEXTREL\b/.test(dynamic)) fail("has text relocations, which Android refuses")

  const headers = tool("llvm-readelf", ["--program-headers", "--wide"])
  const loads = [
    ...headers.matchAll(
      /^\s*LOAD\s+(0x[\da-f]+)\s+(0x[\da-f]+)\s+0x[\da-f]+\s+0x[\da-f]+\s+0x[\da-f]+\s+[RWE ]+?\s+(0x[\da-f]+)$/gm,
    ),
  ].map(([, offset, address, align]) => ({
    offset: BigInt(offset),
    address: BigInt(address),
    align: BigInt(align),
  }))
  if (loads.length === 0) fail("has no loadable segment")
  for (const { offset, address, align } of loads)
    if (align % PAGE !== 0n || offset % PAGE !== address % PAGE)
      fail(
        `has a segment at 0x${address.toString(16)} aligned to 0x${align.toString(16)}, not 16 KB`,
      )
  if (minApi < 29 && /^\s*TLS\s/m.test(headers))
    fail(
      `has an ELF TLS segment, which Android loads from API 29, and its minimum is API ${minApi}`,
    )

  return {
    exported,
    needed,
    alignments: [...new Set(loads.map(({ align }) => `0x${align.toString(16)}`))],
  }
}

/**
 * Links one ELF slice's shared library into `out`: an Android ABI, or Linux for the parity test.
 * Zig compiles the wrapper and its JNI entry as linkSlice does, and links against Android's API
 * stubs of the pin's minimum, with no symbol left undefined. Zig's libc++ goes into the library
 * whole: barretenberg compiled against its headers, which the NDK's libc++ does not match. A
 * version script keeps every symbol but the entry points local, libc++'s with them.
 */
export function linkShared(pin, slice, out) {
  const bb = buildBarretenberg(pin, slice)
  const ndk = androidNdk(pin)
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })

  writeHeader(pin, out)
  // The NDK's jni.h stands alone, so the Linux slice compiles the JNI entry with it as well.
  cpSync(path.join(ndk.sysroot, "usr/include/jni.h"), path.join(out, "jni.h"))
  const objects = [
    compileWrapper(pin, bb, out, "zkm_prover.cpp"),
    compileWrapper(pin, bb, out, "zkm_prover_jni.cpp", [
      `-DZKM_JNI_PROVE=${pin.jni}`,
      `-DZKM_JNI_STEP=${pin.jniStep}`,
      `-DZKM_JNI_FINISH=${pin.jniFinish}`,
    ]),
  ]
  // An archive, so the link takes the Chonk API and leaves the other commands out.
  const api = path.join(out, "libbb-api.a")
  run("zig", ["ar", "rcs", api, ...bb.apiObjects], { env: bb.env })

  const exports = path.join(out, "exports.map")
  const global = pin.androidExports.map((name) => `    ${name};\n`).join("")
  writeFileSync(exports, `{\n  global:\n${global}  local:\n    *;\n};\n`)

  // Zig has no Android libc of its own. This file points it at the NDK's, at the pin's API level.
  const env = { ...bb.env }
  if (bb.minApi) {
    const triple = bb.target.split(".")[0]
    // Below API 29 every thread-local variable is reached through __emutls_get_address. Zig
    // 0.15.1's compiler-rt leaves the last slot of a thread's first table uninitialized, so a thread
    // whose first thread-local variable has index 16 or more gets a garbage address: the crash of
    // barretenberg's pool threads. The NDK's compiler-rt, which every NDK-built library uses, is
    // linked in its place. Both define the symbol weak, so the first definition the link reads
    // wins, and Zig puts its compiler-rt after every input.
    const builtins = read(path.join(ndk.bin, "clang"), [
      `--target=${triple}${bb.minApi}`,
      "-rtlib=compiler-rt",
      "--print-libgcc-file-name",
    ])
    run(path.join(ndk.bin, "llvm-ar"), ["x", `--output=${out}`, builtins, "emutls.c.o"])
    objects.push(path.join(out, "emutls.c.o"))
    const libc = path.join(out, "libc.txt")
    writeFileSync(
      libc,
      [
        `include_dir=${ndk.sysroot}/usr/include`,
        `sys_include_dir=${ndk.sysroot}/usr/include/${triple}`,
        `crt_dir=${ndk.sysroot}/usr/lib/${triple}/${bb.minApi}`,
        "msvc_lib_dir=",
        "kernel32_lib_dir=",
        "gcc_dir=",
        "",
      ].join("\n"),
    )
    env.ZIG_LIBC = libc
  }

  const name = `lib${pin.library}.so`
  const library = path.join(out, name)
  run(
    "zig",
    [
      "c++",
      "-target",
      bb.target,
      "-shared",
      "-o",
      library,
      ...objects,
      api,
      bb.library,
      bb.deflate,
      `-Wl,--version-script=${exports}`,
      `-Wl,-soname,${name}`,
      "-Wl,--gc-sections",
      "-Wl,--no-undefined",
      "-Wl,-z,max-page-size=16384",
    ],
    { env },
  )
  return {
    library,
    minApi: bb.minApi,
    target: bb.target,
    env: bb.env,
    ndk: ndk.version,
    check: checkShared(pin, library, bb.minApi),
  }
}
