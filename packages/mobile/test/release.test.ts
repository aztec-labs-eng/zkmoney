import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { featuresOf } from "../src/logic/features/features.ts"

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const eas = JSON.parse(readFileSync(resolve(app, "eas.json"), "utf8"))
const workflow = readFileSync(resolve(app, "../../.github/workflows/mobile-eas.yml"), "utf8")

/** The app's IDs when app.config.ts loads with `env`, as EAS loads it for a build profile. */
function ids(env: Record<string, string>) {
  const script =
    'const { ios, android } = (await import("./app.config.ts")).default; console.log(JSON.stringify([ios.bundleIdentifier, android.package]))'
  const out = execFileSync(
    process.execPath,
    ["--no-warnings", "--input-type=module", "-e", script],
    {
      cwd: app,
      env: { ...process.env, ...env },
      encoding: "utf8",
    },
  )
  return JSON.parse(out)
}

test("each EAS profile builds its own variant, numbered by app.config.ts, and sends only to internal testers", () => {
  const expected: Record<string, string> = {
    staging: "money.zk.mobile.staging",
    production: "money.zk.mobile",
  }
  assert.deepEqual(Object.keys(eas.build).sort(), Object.keys(expected).sort())
  assert.equal(eas.cli.appVersionSource, "local")
  for (const [name, profile] of Object.entries<{
    env: Record<string, string>
    autoIncrement?: boolean
  }>(eas.build)) {
    assert.deepEqual(ids(profile.env), [expected[name], expected[name]], name)
    assert.equal(profile.autoIncrement, undefined, name)
  }
  assert.deepEqual(Object.keys(eas.submit).sort(), Object.keys(expected).sort())
  for (const [name, profile] of Object.entries<{ android: { track: string } }>(eas.submit)) {
    assert.equal(profile.android.track, "internal", name)
  }
})

/** The hosts and schemes that open the app when app.config.ts loads with `env`. */
function links(env: Record<string, string>) {
  const script =
    'const { scheme, ios, android } = (await import("./app.config.ts")).default; console.log(JSON.stringify({ scheme, domains: ios.associatedDomains, urlTypes: ios.infoPlist.CFBundleURLTypes, filters: android.intentFilters }))'
  const out = execFileSync(
    process.execPath,
    ["--no-warnings", "--input-type=module", "-e", script],
    { cwd: app, env: { ...process.env, ...env }, encoding: "utf8" },
  )
  return JSON.parse(out) as {
    scheme?: string
    domains: string[]
    urlTypes: unknown[]
    filters: { autoVerify: boolean; data: { scheme: string; host: string; path?: string }[] }[]
  }
}

test("each EAS profile opens links on its own variant's apex and wallet host, over https alone", () => {
  const hosts: Record<string, string[]> = {
    staging: ["dev.zk.money", "wallet.dev.zk.money"],
    production: ["zk.money", "wallet.zk.money"],
  }
  for (const [name, profile] of Object.entries<{ env: Record<string, string> }>(eas.build)) {
    const { scheme, domains, urlTypes, filters } = links(profile.env)
    assert.equal(scheme, undefined, name)
    assert.deepEqual(urlTypes, [], name)
    assert.deepEqual(
      domains.filter((domain) => domain.startsWith("applinks:")),
      hosts[name].map((host) => `applinks:${host}`),
      name,
    )
    assert.deepEqual(
      filters.map(({ data }) => [...new Set(data.map(({ host }) => host))]),
      hosts[name].map((host) => [host]),
      name,
    )
    for (const filter of filters) {
      assert.equal(filter.autoVerify, true, name)
      assert.deepEqual([...new Set(filter.data.map(({ scheme }) => scheme))], ["https"], name)
    }
  }
})

test("the staging page makes its paylinks on the host that opens them in the staging build", () => {
  const start = workflow.indexOf("- name: Build the page for staging")
  const step = workflow.slice(start, workflow.indexOf("- name:", start + 1))
  const paylinks = links(eas.build.staging.env)
    .filters.flatMap(({ data }) => data)
    .find(({ path }) => path === "/link")
  assert.ok(paylinks, "the staging build opens /link")
  assert.equal(step.match(/VITE_LINK_ORIGIN: (\S+)/)?.[1], `https://${paylinks.host}`)
})

/** The mandatory update check's settings when app.config.ts loads with `env`. */
function appUpdate(env: Record<string, string>) {
  const script =
    'const { extra } = (await import("./app.config.ts")).default; console.log(JSON.stringify(extra.appUpdate))'
  const out = execFileSync(
    process.execPath,
    ["--no-warnings", "--input-type=module", "-e", script],
    { cwd: app, env: { ...process.env, ...env }, encoding: "utf8" },
  )
  return JSON.parse(out) as { minimumVersionUrl: string; stores: { ios: string; android: string } }
}

test("each EAS profile checks its own tier's minimum and sends an update to its own app's store page", () => {
  const expected: Record<string, { api: string; package: string }> = {
    staging: { api: "https://api.dev.zk.money", package: "money.zk.mobile.staging" },
    production: { api: "https://api.zk.money", package: "money.zk.mobile" },
  }
  for (const [name, profile] of Object.entries<{ env: Record<string, string> }>(eas.build)) {
    const { minimumVersionUrl, stores } = appUpdate(profile.env)
    assert.equal(minimumVersionUrl, `${expected[name].api}/v1/app/minimum-version`, name)
    assert.match(stores.ios, /^https:\/\/[a-z.]+\.apple\.com\//, name)
    assert.ok(stores.ios.endsWith(eas.submit[name].ios.ascAppId), name)
    assert.equal(
      stores.android,
      `https://play.google.com/store/apps/details?id=${expected[name].package}`,
      name,
    )
  }
})

/** What app.config.ts holds when it loads with `env`: the paths are its Android link filters'. */
function loaded(env: Record<string, string>) {
  const script =
    'const { extra, ios, android } = (await import("./app.config.ts")).default; console.log(JSON.stringify({ extra, faceID: ios.infoPlist.NSFaceIDUsageDescription, paths: android.intentFilters.flatMap((f) => f.data.map((d) => d.path)) }))'
  const out = execFileSync(
    process.execPath,
    ["--no-warnings", "--input-type=module", "-e", script],
    { cwd: app, env: { ...process.env, ...env }, encoding: "utf8" },
  )
  return JSON.parse(out) as { extra: unknown; faceID: string; paths: (string | null)[] }
}

/** The features the app reads, and Face ID's words, when app.config.ts loads with `env`. */
function features(env: Record<string, string>) {
  const { extra, faceID } = loaded(env)
  return { ...featuresOf(extra), faceID }
}

test("only the staging build shows the multi-passkey flow, both show the search dock, and production's Face ID words name no payment", () => {
  assert.deepEqual(features(eas.build.staging.env), {
    multiPasskey: true,
    searchDock: true,
    splitBill: true,
    faceID: "zk.money uses Face ID to open your wallet and approve payments on this phone.",
  })
  assert.deepEqual(features(eas.build.production.env), {
    multiPasskey: false,
    searchDock: true,
    splitBill: false,
    faceID: "zk.money uses Face ID to open your wallet on this phone.",
  })
})

/** The passkey environment the release workflow builds `variant`'s page with. */
function pageEnvironment(variant: string) {
  const start = workflow.indexOf(`- name: Build the page for ${variant}`)
  assert.ok(start >= 0, variant)
  const step = workflow.slice(start, workflow.indexOf("- name:", start + 1))
  return step.match(/VITE_PASSKEY_ENVIRONMENT: (\S+)/)?.[1]
}

test("each variant's page offers the multi-passkey flow exactly when the variant shows it", () => {
  for (const variant of ["staging", "production"]) {
    // mobile-engine's `multiPasskeyOf`: a page built for production's passkeys offers none.
    const offered = pageEnvironment(variant) !== "production"
    assert.equal(features(eas.build[variant].env).multiPasskey, offered, variant)
  }
})

test("a release build refuses from JavaScript each request that carries a kept answer or a phone key's secret", () => {
  const native = resolve(app, "modules/wallet-engine")
  for (const file of [
    "ios/WalletEngineModule.swift",
    "android/src/main/java/money/zk/walletengine/WalletEngineModule.kt",
  ]) {
    const source = readFileSync(resolve(native, file), "utf8")
    const set = source.match(/\brecorded\b[^=\n]*=\s*(?:setOf\(|\[)([^\])]*)/)?.[1] ?? ""
    const names = [...set.matchAll(/"(\w+)"/g)].map((name) => name[1]).sort()
    assert.deepEqual(names, ["createPasskeyFromRecord", "phoneKeySignIn", "reopen", "signIn"], file)
  }
})

test("each variant opens split links on Android exactly when its page reads them", () => {
  for (const variant of ["staging", "production"]) {
    // mobile-engine's `splitBillOf`: a page built for production's passkeys reads none.
    const reads = pageEnvironment(variant) !== "production"
    const { extra, paths } = loaded(eas.build[variant].env)
    assert.equal(featuresOf(extra).splitBill, reads, variant)
    assert.equal(paths.includes("/split"), reads, variant)
    assert.equal(paths.includes("/s"), reads, variant)
  }
})

/** What of a Swift file compiles outside a development build for a simulator, comments left out. */
function shipped(source: string) {
  // One entry per open `#if`: whether its current branch is a development build's on a simulator.
  const open: { guarded: boolean }[] = []
  return source
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => {
      if (line.startsWith("#if ")) {
        open.push({ guarded: line === "#if DEBUG && targetEnvironment(simulator)" })
        return false
      }
      const branch = open.at(-1)
      if (branch && /^#else/.test(line)) branch.guarded = false
      if (line === "#endif") open.pop()
      if (/^(#else|#endif|\/\/)/.test(line)) return false
      return line !== "" && !open.some(({ guarded }) => guarded)
    })
    .join("\n")
}

test("a software passkey exists only in a development build for a simulator", () => {
  const ios = resolve(app, "modules/wallet-engine/ios")
  const swift = (file: string) => readFileSync(resolve(ios, file), "utf8")
  assert.equal(shipped(swift("SoftwarePasskey.swift")), "")
  for (const file of readdirSync(ios).filter((name) => name.endsWith(".swift")))
    assert.doesNotMatch(shipped(swift(file)), /SoftwarePasskey|software-passkeys/, file)
  // `DEBUG` is Xcode's Debug configuration, which no EAS profile builds and the pod never sets.
  assert.doesNotMatch(swift("WalletEngine.podspec"), /DEBUG/)
  for (const [name, profile] of Object.entries<Record<string, unknown>>(eas.build)) {
    assert.equal(profile.developmentClient, undefined, name)
    assert.deepEqual(Object.keys(profile.ios as object), ["image"], name)
  }
  assert.match(
    readFileSync(resolve(app, "App.tsx"), "utf8"),
    /const softwarePasskeys = __DEV__ && /,
  )
})

test("a software passkey answers only a localhost page on the sandbox", () => {
  const read = (file: string) =>
    readFileSync(resolve(app, "modules/wallet-engine/ios", file), "utf8")
  const passkey = read("SoftwarePasskey.swift")
  assert.match(passkey, /func serves\(_ rpId: String\?\) -> Bool \{ rpId == "localhost" \}/)
  assert.match(passkey, /guard serves\(request\.rpId\) else \{ return false \}/)
  assert.match(passkey, /\["network"\] as\? String == "sandbox"/)
  // Each prompt asks `answers` first.
  const prompts = read("PasskeyPrompt.swift")
  const answered = prompts.match(
    /if (backup == nil, )?try await SoftwarePasskey\.answers\(request\) \{\s+return try await SoftwarePasskey\.\w+\(/g,
  )
  assert.equal(answered?.length, 3)
  // A backup passkey's request still goes to iOS.
  assert.match(
    prompts,
    /if backup == nil, try await SoftwarePasskey\.answers\(request\) \{\s+return try await SoftwarePasskey\.create\(/,
  )
  assert.equal(prompts.match(/SoftwarePasskey\./g)?.length, 6)
})

test("an Android software passkey exists only in the debug build", () => {
  const src = resolve(app, "modules/wallet-engine/android/src")
  // Gradle compiles `src/debug` into the debug build alone. A release build and React Native's
  // `debugOptimized`, which falls back to the module's release, compile `src/release`.
  const holders = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".kt"))
    .filter((file) => /SoftwarePasskeys/.test(readFileSync(resolve(src, file), "utf8")))
    .filter((file) => file !== "main/java/money/zk/walletengine/PasskeyStandIn.kt")
  assert.deepEqual(holders, ["debug/java/money/zk/walletengine/SoftwarePasskeys.kt"])
  assert.match(
    readFileSync(resolve(src, "release/java/money/zk/walletengine/NoPasskeyStandIn.kt"), "utf8"),
    /^internal val passkeyStandIn: PasskeyStandIn\? = null$/m,
  )
  const gradle = readFileSync(resolve(src, "../build.gradle"), "utf8")
  assert.doesNotMatch(gradle, /src\/debug|buildTypes|matchingFallbacks/)
  for (const [name, profile] of Object.entries<{ android: object }>(eas.build)) {
    assert.deepEqual(Object.keys(profile.android).sort(), ["buildType", "image"], name)
    assert.equal((profile.android as { buildType: string }).buildType, "app-bundle", name)
  }
})

test("an Android software passkey answers only a localhost page on the sandbox, on an emulator", () => {
  const read = (file: string) =>
    readFileSync(resolve(app, "modules/wallet-engine/android/src", file), "utf8")
  const passkeys = read("debug/java/money/zk/walletengine/SoftwarePasskeys.kt")
  assert.match(
    passkeys,
    /rpId == "localhost" && Build\.HARDWARE in setOf\("ranchu", "goldfish"\)\n/,
  )
  assert.match(passkeys, /if \(!serves\(rpId\)\) return false/)
  assert.match(passkeys, /optString\("network"\) == "sandbox"\n/)
  // The prompt reaches it only through `standIn`, which asks `answers` first.
  const prompt = read("main/java/money/zk/walletengine/PasskeyPrompt.kt")
  assert.match(prompt, /passkeyStandIn\?\.takeIf \{ it\.answers\(rpId\) \}/)
  assert.equal(prompt.match(/passkeyStandIn/g)?.length, 1)
  // A backup passkey's request still goes to Android.
  assert.match(prompt, /val standIn = if \(backup == null\) standIn\(request\.rpId\) else null\n/)
})

test("EAS builds the app with the Xcode that the release workflow builds the prover with", () => {
  const prover = workflow.match(/Xcode_(\d+\.\d+)\.app/)?.[1]
  for (const [name, profile] of Object.entries<{ ios: { image: string } }>(eas.build)) {
    assert.equal(profile.ios.image.match(/xcode-(\d+\.\d+)$/)?.[1], prover, name)
  }
})

const easignore = readFileSync(resolve(app, "../../.easignore"), "utf8")
  .split("\n")
  .filter((line) => line !== "" && !line.startsWith("#"))

test("no .easignore pattern ends in a slash, since EAS tests a folder's path without one", () => {
  const patterns = easignore
  assert.ok(patterns.includes("!/packages/mobile"))
  assert.deepEqual(
    patterns.filter((pattern) => pattern.endsWith("/")),
    [],
  )
})

test("the EAS upload keeps each package the app links from the monorepo", () => {
  const { dependencies, devDependencies } = JSON.parse(
    readFileSync(resolve(app, "package.json"), "utf8"),
  )
  const linked = Object.values<string>({ ...dependencies, ...devDependencies })
    .filter((spec) => spec.startsWith("link:../"))
    .map((spec) => "!/packages/" + spec.slice("link:../".length))
  assert.ok(linked.length > 0)
  for (const pattern of linked) assert.ok(easignore.includes(pattern), pattern)
})
