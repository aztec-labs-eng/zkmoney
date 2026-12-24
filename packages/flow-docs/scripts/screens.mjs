// Captures each flow's wallet screens into screens/<flow>-<name>.jpg with the web wallet's
// `ui:capture`, which serves the wallet on fixtures and needs a bootstrapped checkout.
// Usage: node scripts/screens.mjs [--port N] [flow ...]. It uses macOS `sips`, else ffmpeg.
import { execFileSync } from "node:child_process"
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const site = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const wallet = resolve(site, "../web-wallet")
const args = process.argv.slice(2)
const port = args[0] === "--port" ? args.splice(0, 2)[1] : "5499"
const keys = args.length ? args : readdirSync(join(site, "flows")).map((f) => f.slice(0, -4))

const jpg = (from, to) =>
  process.platform === "darwin"
    ? execFileSync(
        "sips",
        ["-s", "format", "jpeg", "-s", "formatOptions", "70", from, "--out", to],
        { stdio: "ignore" },
      )
    : execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", from, "-q:v", "5", to])

// One capture run serves one flow, scenario and fixture. A fixture stays on for the rest of a run, and
// some seed only on the page the run starts on, so a path that names its own `demo` starts one.
const runs = new Map()
for (const key of keys) {
  const { screens = {} } = (await import(join(site, "flows", `${key}.mjs`))).default
  for (const [name, s] of Object.entries(screens)) {
    const scenario = s.scenario ?? "fresh"
    const bootstrap = s.path.includes("demo=") ? s.path : undefined
    const run = [key, scenario, bootstrap].join(" ")
    if (!runs.has(run)) runs.set(run, { scenario, bootstrap, shots: [] })
    runs.get(run).shots.push({ ...s, file: `${key}-${name}` })
  }
}
for (const { scenario, bootstrap, shots } of runs.values()) {
  const dir = mkdtempSync(join(tmpdir(), "flow-screens-"))
  const steps = shots.flatMap((s, i) => [
    ...(i ? [{ action: "goto", path: s.path }] : []),
    { action: "waitFor", selector: s.ready ?? "main, [role=dialog]", first: true },
    ...(s.steps ?? []),
    { action: "wait", ms: 700 },
    { action: "screenshot", file: `${s.file}.png`, state: s.file },
  ])
  const plan = join(dir, "plan.json")
  // The first step waits for the screen, so the capture's own check only needs a page.
  const ready = { selector: "body" }
  const { path } = shots[0]
  writeFileSync(
    plan,
    JSON.stringify({ scenario, bootstrap, path, ready, steps, finalScreenshot: false }),
  )
  const out = join(dir, "out")
  execFileSync(
    "pnpm",
    ["ui:capture", "--plan", plan, "--viewport", "402x879", "--port", port, "--output-dir", out],
    { cwd: wallet, stdio: "inherit" },
  )
  for (const s of shots)
    jpg(join(out, "402x879", `${s.file}.png`), join(site, "screens", `${s.file}.jpg`))
}
