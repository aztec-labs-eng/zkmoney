import { mkdir, writeFile, readFile, rm } from "node:fs/promises"
import { createServer as listen } from "node:net"
import path from "node:path"
import { pathToFileURL, fileURLToPath } from "node:url"
import { startRecorder } from "./recorder.mjs"
import { ffmpeg } from "./ffmpeg.mjs"

const KIT_LIB = path.dirname(fileURLToPath(import.meta.url))
export const REPO = path.resolve(KIT_LIB, "../../..")
const WALLET = path.join(REPO, "packages/web-wallet")
const UICAP = path.join(WALLET, "scripts/ui-capture")

// The kit reuses the repo's own capture machinery: the demo-fixture Vite
// server, the network guard, the plan step runner and the Playwright loader.
const { startCaptureServer } = await import(pathToFileURL(path.join(UICAP, "server.mjs")))
const { loadChromium, localBaseUrl, urlAtOrigin, installCaptureGuard, verificationErrors } =
  await import(pathToFileURL(path.join(UICAP, "capture-support.mjs")))
const { locatorFor, runStep, settle, FIXTURE_TIME } = await import(
  pathToFileURL(path.join(UICAP, "plan.mjs"))
)
const scenarioNames = Object.keys(
  JSON.parse(await readFile(path.join(WALLET, "src/dev/demoScenarios.json"), "utf8")),
)

export const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = listen()
    probe.once("error", reject)
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })

/**
 * Drives the wallet through `plan.steps` against the ui-capture demo server and
 * records the result for the tutorial render. A step is any ui-capture plan
 * action, plus:
 *   { beat: "id", note? }          — named edit anchor; screenshots + timestamp
 *   { action: "type", value, ... } — like fill but presses keys one by one and
 *                                    records keystroke times for audio
 *
 * plan: { scenario, bootstrap?, path?, ready?, steps, viewport?, fixtureTime?,
 *         intervalMs?, variant? } — variant: "mobile" captures the phone layout
 *         (<=640px) at 390x844 CSS, DSF 3 → 1170x2532 portrait frames, writing
 *         .frames-mobile/ and shots-mobile/ instead.
 *
 * Writes into <dir>:
 *   .frames[-<variant>]/          raw frames + frames.json (gitignored)
 *   shots[-<variant>]/beats.json  beat anchors + pointer/keystroke events (committed)
 *   shots[-<variant>]/NN-<id>.jpg one proof per beat (committed)
 *   shots[-<variant>]/report.json capture report: commit, guard verdict, console errors
 */
/** Skips the paylink explainer a new browser shows before the first link's amount form. */
export const PAYLINK_INFO_SEEN = { "webwallet.hide-paylink-info": "true" }

export async function captureTutorial(dir, plan) {
  const scenario = plan.scenario ?? "activity"
  if (!scenarioNames.includes(scenario)) {
    throw new Error(`Unknown demo scenario "${scenario}" — expected ${scenarioNames.join(" | ")}`)
  }
  const variant = plan.variant ?? null
  const suffix = variant ? `-${variant}` : ""
  const viewport =
    plan.viewport ?? (variant === "mobile" ? { width: 390, height: 844 } : { width: 1920, height: 1080 })
  const dsf = plan.deviceScaleFactor ?? (variant === "mobile" ? 3 : 2)
  const framesDir = path.join(dir, `.frames${suffix}`)
  const shotsDir = path.join(dir, `shots${suffix}`)
  await rm(framesDir, { recursive: true, force: true }) // scratch — never committed
  await rm(shotsDir, { recursive: true, force: true }) // beats.json is rewritten below
  await mkdir(framesDir, { recursive: true })
  await mkdir(shotsDir, { recursive: true })

  const chromium = loadChromium(REPO, process.env.TUTORIAL_BROWSER_CACHE)
  const port = plan.port ?? (await freePort())
  const { server, origin } = await startCaptureServer(port)
  const base = localBaseUrl(origin)

  const report = {
    ok: false,
    scenario,
    variant,
    viewport,
    deviceScaleFactor: dsf,
    fixtureTime: plan.fixtureTime ?? FIXTURE_TIME,
    beats: [],
    events: [],
    commit: null,
  }
  let browser
  try {
    browser = await chromium.launch({
      headless: true,
      // CDP screenshots ignore the context's deviceScaleFactor; the flag is
      // what actually makes frames come out at 3840x2160.
      args: ["--disable-dev-shm-usage", `--force-device-scale-factor=${dsf}`],
    })
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: dsf,
      colorScheme: "dark",
      // "reduce" keeps beat proofs deterministic; "no-preference" lets the
      // app's own transitions animate — smoother on camera now that the
      // recorder keeps pace with them.
      reducedMotion: plan.reducedMotion ?? "reduce",
      locale: "en-US",
      timezoneId: "UTC",
      serviceWorkers: "block",
      ...(plan.contextOptions ?? {}),
    })
    // Device flags a fresh browser lacks, such as a first-use sheet already dismissed.
    if (plan.localStorage) {
      await context.addInitScript((items) => {
        for (const [key, value] of Object.entries(items)) localStorage.setItem(key, value)
      }, plan.localStorage)
    }
    // Every origin the capture serves needs local-network access — Chromium
    // otherwise blocks vite's HMR websocket on a dev-server segment.
    for (const allowed of [base.origin, ...(plan.allowedOrigins ?? [])]) {
      await context.grantPermissions(["local-network-access"], { origin: allowed })
    }
    await installCaptureGuard(
      context,
      base,
      report,
      plan.blockedProxyPrefixes ?? [],
      plan.allowedOrigins,
    )
    // Route stubs sit in front of the guard: register the broad patterns first
    // and the specific ones last — Playwright runs matching handlers newest-first.
    for (const stub of plan.routeStubs ?? []) {
      await context.route(stub.url, (route) =>
        route.fulfill({
          status: stub.status ?? 200,
          contentType: stub.json !== undefined ? "application/json" : stub.contentType,
          body: stub.json !== undefined ? JSON.stringify(stub.json) : stub.body,
        }),
      )
    }
    const page = await context.newPage()
    await page.clock.setFixedTime(new Date(plan.fixtureTime ?? FIXTURE_TIME))
    const timeout = plan.timeout ?? 30_000
    page.setDefaultTimeout(timeout)

    const recorder = await startRecorder(page, framesDir, {
      maxWidth: viewport.width * dsf,
      maxHeight: viewport.height * dsf,
    })
    const beats = []
    const events = []

    const recordTarget = async (step) => {
      try {
        const box = await locatorFor(page, step).boundingBox()
        if (box) {
          events.push({
            type: step.action === "type" ? "type" : "click",
            at: recorder.now(),
            x: box.x + box.width / 2,
            y: box.y + box.height / 2,
            target: step.name ?? step.label ?? step.text ?? step.selector ?? step.testId ?? "",
          })
        }
      } catch {
        // A target that can't be boxed still gets clicked; the pulse is cosmetic.
      }
    }

    try {
      // A capture may span several local apps (the launch campaign's dev
      // server, then the wallet's). Each segment bootstraps on its own origin
      // and the steps run against it; beats and events keep numbering across
      // the seam so the timeline treats it as one continuous take.
      const defaultBootstrap =
        plan.bootstrap ??
        (scenario === "onboarding"
          ? "/claim?demo=onboarding&mock=create&handle=demo"
          : `/?demo=${scenario}`)
      const segments = plan.segments ?? [
        { bootstrap: defaultBootstrap, path: plan.path, ready: plan.ready, steps: plan.steps },
      ]

      let beatIndex = 0
      let firstSegment = true
      for (const segment of segments) {
        const segBase = new URL(segment.origin ?? base.origin)
        const bootstrap = segment.bootstrap ?? defaultBootstrap
        if (firstSegment) report.bootstrap = bootstrap
        if (!firstSegment) events.push({ type: "nav", at: recorder.now() })
        firstSegment = false
        await page.goto(urlAtOrigin(segBase, bootstrap), {
          waitUntil: "domcontentloaded",
          timeout,
        })
        await locatorFor(
          page,
          segment.ready ??
            { selector: scenario === "onboarding" ? ".ww-invite" : ".ww-shell" },
        ).waitFor({ state: "visible" })
        if (segment.path) {
          await page.goto(urlAtOrigin(segBase, segment.path), {
            waitUntil: "domcontentloaded",
            timeout,
          })
        }

        for (const step of segment.steps ?? []) {
        if (step.beat) {
          // settle: false marks a hard cut point — skipping this beat's
          // segment drops whatever the wait-for would have animated through.
          if (step.settle !== false) await settle(page)
          const file = await recorder.snapShot(`beat-${String(beatIndex).padStart(2, "0")}-${step.beat}`)
          const beat = { id: step.beat, at: recorder.now(), frame: file, url: page.url() }
          if (step.note) beat.note = step.note
          beats.push(beat)
          beatIndex++
          continue
        }
        if (step.action === "type") {
          const keys = []
          const locator = locatorFor(page, step)
          let box = null
          try {
            box = await locator.boundingBox()
          } catch {
            // Cosmetic only — the pulse is skipped when the box can't be read.
          }
          await locator.click({ timeout })
          const cx = box ? box.x + box.width / 2 : null
          const cy = box ? box.y + box.height / 2 : null
          if (cx !== null) events.push({ type: "click", at: recorder.now(), x: cx, y: cy, target: step.name ?? step.label ?? step.selector ?? "" })
          for (const char of String(step.value)) {
            await locator.pressSequentially(char, { delay: step.delay ?? 90 })
            keys.push(recorder.now())
          }
          events.push({ type: "type", at: keys[0] ?? recorder.now(), keys, target: step.name ?? step.label ?? step.selector ?? "" })
          continue
        }
        // "eval" runs a function in the page — for CSS/JS that isn't a plan
        // action, e.g. suppressing notification toasts between beats.
        if (step.action === "eval") {
          await page.evaluate(step.fn, step.arg)
          continue
        }
        // "maybeClick" resolves only if the target appears within `step.ms`
        // (default 2s) — for draining opportunistic UI like toast banners.
        if (step.action === "maybeClick") {
          const hit = await locatorFor(page, step)
            .waitFor({ state: "visible", timeout: step.ms ?? 2000 })
            .then(() => true)
            .catch(() => false)
          if (hit) {
            await recordTarget(step)
            await locatorFor(page, step).click({ timeout })
          }
          continue
        }
        if (["click", "fill", "hover", "check", "uncheck", "select"].includes(step.action)) {
          await recordTarget(step)
        }
        // A goto unloads the page: everything after this point in the current
        // beat's window is a loading screen. The timeline cuts the segment
        // here, so the black frames never reach the video.
        if (step.action === "goto") {
          events.push({ type: "nav", at: recorder.now() })
        }
        await runStep(page, step, { base: segBase, timeout, shot: async () => {} })
        }
        await settle(page)
      }
    } finally {
      const { frames, captureRetries, endedAt } = await recorder.finish()
      report.captureRetries = captureRetries
      report.endedAt = endedAt
      await writeFile(
        path.join(framesDir, "frames.json"),
        `${JSON.stringify({ viewport, deviceScaleFactor: dsf, variant, frames, endedAt }, null, 2)}\n`,
      )
      await context.close()
    }

    // Committed beat proofs: 1920-wide JPEGs alongside beats.json.
    for (const [index, beat] of beats.entries()) {
      const proof = `${String(index + 1).padStart(2, "0")}-${beat.id}.jpg`
      await ffmpeg([
        "-i",
        path.join(framesDir, beat.frame),
        "-vf",
        "scale='min(iw,1920)':-2",
        "-q:v",
        "4",
        path.join(shotsDir, proof),
      ])
      beat.proof = `shots/${proof}`
    }
    // L1/service traffic must never leave the capture box: the fixture profile points every
    // backend at `*.ui-capture.invalid` sentinels, so a blocked request to one of them is the
    // guard working, not a leak. Anything else still fails the run.
    const sentinel = (href) => {
      try { return new URL(href).hostname.endsWith(".ui-capture.invalid") } catch { return false }
    }
    report.sentinelBlocked = (report.externalRequests ?? []).filter(sentinel)
    report.externalRequests = (report.externalRequests ?? []).filter((href) => !sentinel(href))
    report.consoleErrors = (report.consoleErrors ?? []).filter(
      (text) => !text.includes("ERR_BLOCKED_BY_CLIENT"),
    )
    report.beats = beats
    report.events = events
    report.ok = verificationErrors(report).length === 0
    await writeFile(
      path.join(shotsDir, "beats.json"),
      `${JSON.stringify({ viewport, deviceScaleFactor: dsf, beats, events }, null, 2)}\n`,
    )
  } finally {
    await browser?.close()
    await server.close()
  }
  report.verificationErrors = verificationErrors(report)
  await writeFile(path.join(shotsDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`)
  if (report.verificationErrors.length) {
    throw new Error(`Capture guard tripped: ${report.verificationErrors.join(", ")} — see shots/report.json`)
  }
  return report
}
