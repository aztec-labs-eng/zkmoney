import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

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
