/**
 * Screenshots of the three surfaces, for looking at rather than asserting on.
 *
 * `SHOTS=live` installs the built extension and drives the pay page through its whole chain the way
 * `payChain.spec.ts` does, shooting each stage and saving what every id'd element held. The default
 * mode re-renders those saved states over the CURRENT `dist/` in seconds, so a style change can be
 * looked at without proving anything again. The popup is the real bundle over a `chrome` shim that
 * answers with what the live run captured, so a change to its markup shows up too.
 *
 * The card is the built content script over a Gmail-shaped page, and the pay page's actions are
 * shot once more through the built page script. Both run over a `chrome` shim that answers with a
 * synthetic verdict and proof job, so a change to either script shows without a live run.
 *
 *   SHOTS=live npx playwright test -c test/ui/playwright.config.ts   # ~4 minutes, needs dist/
 *   npx playwright test -c test/ui/playwright.config.ts              # seconds, needs a live run
 *
 * PNGs land in `test-results/ui/<surface>-<stage>-<tag>-<viewport>.png`. `SHOTS_TAG` names the tag,
 * `SHOTS_OUT` moves the directory and `SHOTS_DIST` shoots another build.
 */

import {
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { createServer, type Server } from "node:http"
import { extname, join, normalize } from "node:path"
import { fileURLToPath } from "node:url"
import { chromium, expect, test, type Browser, type Page } from "@playwright/test"

import { INVOICE } from "../e2e/invoice.ts"
import { attachedMessage, printedMessage } from "../e2e/message.ts"
import { clearProvingQueue, DIST, loadExtension, stubGmailSession } from "../browser/harness"

const OUT =
  process.env.SHOTS_OUT ??
  fileURLToPath(new URL("../../test-results/ui/", import.meta.url)).replace(/\/$/, "")
const ROOT = process.env.SHOTS_DIST ?? DIST
/** Outside test-results/, which every Playwright run in this package wipes at startup. */
const SNAP = fileURLToPath(new URL("./snapshots/", import.meta.url)).replace(/\/$/, "")
const TAG = process.env.SHOTS_TAG ?? "v3"
const THREADS = Number(process.env.PROVE_THREADS ?? 16)
const LIVE = process.env.SHOTS === "live"

const RECORDS = (
  JSON.parse(readFileSync(new URL("../fixtures/corpus/keys.json", import.meta.url), "utf8")) as {
    records: Record<string, string>
  }
).records

type Viewport = { width: number; height: number }
const PAGE: Record<string, Viewport> = {
  desktop: { width: 1024, height: 900 },
  mobile: { width: 400, height: 800 },
}
const POPUP: Record<string, Viewport> = {
  popup: { width: 460, height: 600 },
  mobile: { width: 380, height: 600 },
}

async function shoot(page: Page, name: string, viewports: Record<string, Viewport>): Promise<void> {
  mkdirSync(OUT, { recursive: true })
  for (const [label, size] of Object.entries(viewports)) {
    await page.setViewportSize(size)
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(150)
    const path = join(OUT, `${name}-${TAG}-${label}.png`)
    await page.screenshot({ path, fullPage: true })
    console.log(`  shot ${path}`)
  }
}

/** The pay page from its top to the stepper: who, how much, how sure, and what can be pressed. */
async function shootAction(page: Page, name: string): Promise<void> {
  for (const [label, size] of Object.entries(PAGE)) {
    await page.setViewportSize(size)
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(150)
    const clip = await page.evaluate(() => {
      const main = document.querySelector("main")!.getBoundingClientRect()
      const steps = document.querySelector(".steps")!.getBoundingClientRect()
      return { x: main.left, y: main.top, width: main.width, height: steps.top - main.top - 8 }
    })
    const path = join(OUT, `${name}-action-${TAG}-${label}.png`)
    await page.screenshot({ path, clip })
    console.log(`  shot ${path}`)
  }
}

// ---- the pay page's state, by id ------------------------------------------------------------

/** Elements whose content the script writes. Their innerHTML is captured and replayed. */
const CONTENT_IDS = [
  "title",
  "amount",
  "score",
  "missing",
  "steps",
  "rows",
  "pay-service",
  "prove-where",
  "prove-again",
  "pay-service-url",
  "details-rows",
]
/** Containers the script only shows or hides. Their markup is the page's own. */
const TOGGLE_IDS = ["pay-service-link", "details"]

interface Held {
  hidden: boolean
  html?: string
  className?: string
  disabled?: boolean
}
interface PayState {
  bodyState: string | null
  held: Record<string, Held>
}

function capturePayState(page: Page): Promise<PayState> {
  return page.evaluate(
    ({ content, toggle }) => {
      const held: Record<string, Held> = {}
      for (const id of content) {
        const el = document.getElementById(id) as HTMLElement & { disabled?: boolean }
        held[id] = {
          hidden: el.hidden,
          html: el.innerHTML,
          className: el.className,
          disabled: el.disabled ?? false,
        }
      }
      for (const id of toggle) held[id] = { hidden: document.getElementById(id)!.hidden }
      return { bodyState: document.body.dataset.state ?? null, held }
    },
    { content: CONTENT_IDS, toggle: TOGGLE_IDS },
  )
}

function applyPayState(page: Page, state: PayState): Promise<void> {
  return page.evaluate((state) => {
    if (state.bodyState) document.body.dataset.state = state.bodyState
    else delete document.body.dataset.state
    for (const [id, held] of Object.entries(state.held)) {
      const el = document.getElementById(id) as HTMLElement & { disabled?: boolean }
      if (!el) throw new Error(`pay.html has no #${id}`)
      el.hidden = held.hidden
      if (held.html !== undefined) el.innerHTML = held.html
      if (held.className !== undefined) el.className = held.className
      if (held.disabled !== undefined && "disabled" in el) el.disabled = held.disabled
    }
  }, state)
}

async function capturePay(page: Page, stage: string): Promise<void> {
  mkdirSync(SNAP, { recursive: true })
  writeFileSync(join(SNAP, `pay-${stage}.json`), JSON.stringify(await capturePayState(page)))
  await shoot(page, `pay-${stage}`, PAGE)
  await shootAction(page, `pay-${stage}`)
}

// ---- the popup's inputs -------------------------------------------------------------------------

interface PopupFixture {
  capturedAt: number
  status: unknown
  entries: unknown
  storage: Record<string, unknown>
}

type Extension = Awaited<ReturnType<typeof loadExtension>>

async function capturePopup(ext: Extension, stage: string): Promise<void> {
  const page = await ext.context.newPage()
  await page.goto(`chrome-extension://${ext.extensionId}/popup.html`)
  await expect(page.locator(".mx-proof").first()).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(1_200)
  await shoot(page, `popup-${stage}`, POPUP)

  const ask = (type: string) =>
    page.evaluate(
      (type) => chrome.runtime.sendMessage({ type }) as Promise<{ ok: boolean; data: unknown }>,
      type,
    )
  const status = (await ask("SESSION_STATUS")).data
  const entries = (await ask("SESSION_LOG")).data
  const storage = await ext.worker.evaluate(async () => {
    const all = await chrome.storage.local.get(null)
    return Object.fromEntries(
      Object.entries(all).filter(([k]) => k === "prove.index" || k.startsWith("prove.job.")),
    )
  })
  const fixture: PopupFixture = { capturedAt: Date.now(), status, entries, storage }
  mkdirSync(SNAP, { recursive: true })
  writeFileSync(join(SNAP, `popup-${stage}.json`), JSON.stringify(fixture))
  await page.close()
}

/** What a live run would capture, for looking at the popup before one has. */
function fallbackPopup(): PopupFixture {
  const now = Date.UTC(2026, 8, 10, 16, 0, 0)
  const job = (id: string, patch: Record<string, unknown>) => ({
    id,
    bytes: 4812,
    bodyHash: "bh",
    attempts: 1,
    enqueuedAt: now - 300_000,
    error: null,
    resultBytes: 0,
    ...patch,
  })
  const entry = (id: string, source: string) => ({
    id,
    at: now - 300_000,
    outcome: "verified",
    reason: "",
    signed: true,
    aligned: true,
    signingDomain: INVOICE.domain,
    payeeDomain: INVOICE.domain,
    repair: null,
    rebuilt: false,
    amount: { value: INVOICE.total, currency: INVOICE.currency, source },
    iban: INVOICE.iban,
    ukAccount: null,
    accountName: INVOICE.payee,
    payoutSource: source,
    reference: INVOICE.reference,
    log: ["dkim: d=acme.com s=s1 rsa-sha256 verifies", "align: From acme.com, aligned"],
    parse: [`total: ${INVOICE.total} ${INVOICE.currency}`],
  })
  const done = job("demo-printed", {
    status: "done",
    done: 1,
    total: 1,
    note: "proof kept",
    startedAt: now - 290_000,
    finishedAt: now - 105_000,
    beatAt: now - 105_000,
    resultBytes: 86_000,
  })
  const running = job("demo-attached", {
    status: "running",
    bytes: 25_400,
    done: 1,
    total: 3,
    note: "proving",
    startedAt: now - 72_000,
    finishedAt: null,
    beatAt: now,
  })
  return {
    capturedAt: now,
    status: { ready: true, messages: 2 },
    entries: [entry("demo-attached", "pdf"), entry("demo-printed", "text")],
    storage: {
      "prove.index": [done.id, running.id],
      [`prove.job.${done.id}`]: done,
      [`prove.job.${running.id}`]: running,
    },
  }
}

/** `chrome`, answering the popup with what a live run captured. Time is frozen at the capture. */
async function shimChrome(page: Page, fixture: PopupFixture): Promise<void> {
  await page.addInitScript((fixture) => {
    const noop = { addListener() {}, removeListener() {} }
    const shim = {
      runtime: {
        sendMessage: async (message: { type: string }) => {
          switch (message.type) {
            case "SESSION_STATUS":
              return { ok: true, data: fixture.status }
            case "SESSION_LOG":
              return { ok: true, data: fixture.entries }
            default:
              return { ok: false, error: `no stub for ${message.type}` }
          }
        },
        onMessage: noop,
      },
      storage: {
        local: {
          get: async (keys: null | string | string[]) => {
            const wanted =
              keys === null ? Object.keys(fixture.storage) : Array.isArray(keys) ? keys : [keys]
            return Object.fromEntries(
              wanted.filter((k) => k in fixture.storage).map((k) => [k, fixture.storage[k]]),
            )
          },
        },
        onChanged: noop,
      },
    }
    ;(window as unknown as { chrome: unknown }).chrome = shim
    Date.now = () => fixture.capturedAt
  }, fixture)
}

// ---- the card and the pay page, over a shim ---------------------------------------------------

/** When the synthetic proofs below were running. Time is frozen there, so elapsed figures hold. */
const NOW = Date.UTC(2026, 8, 10, 16, 0, 0)

const TRACE = [
  "dkim: found 1 signature",
  `dkim: d=${INVOICE.domain} s=${INVOICE.selector} a=rsa-sha256 c=relaxed/relaxed`,
  "dkim: body hash bh= matches",
  "dkim: header signature verifies",
  `align: From ${INVOICE.domain}, d=${INVOICE.domain}: aligned`,
]

/** A `MessageVerdict` for the demo invoice. */
function verdictFor(id: string, patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    signed: true,
    aligned: true,
    signingDomain: INVOICE.domain,
    payeeDomain: INVOICE.domain,
    reason: "",
    bodyHash: null,
    amount: { value: INVOICE.total, currency: INVOICE.currency, source: "text" },
    extraction: null,
    figures: [],
    reference: INVOICE.reference,
    iban: INVOICE.iban,
    ukAccount: null,
    accountName: INVOICE.payee,
    bankName: null,
    bic: null,
    payoutSource: "text",
    payee: { name: INVOICE.payee, at: "bank", kind: "business", source: "text" },
    expiredAt: null,
    provability: { level: "full", reasons: [] },
    outcome: "verified",
    repair: null,
    raw: null,
    rebuilt: false,
    log: TRACE,
    parse: [`total: ${INVOICE.total} ${INVOICE.currency}`],
    ...patch,
  }
}

/** A `ProofJob` for that invoice. */
function jobFor(id: string, patch: Record<string, unknown>): Record<string, unknown> {
  return {
    id,
    status: "queued",
    bytes: 4812,
    bodyHash: "bh",
    done: 0,
    total: 0,
    note: "",
    attempts: 1,
    enqueuedAt: NOW - 300_000,
    startedAt: null,
    finishedAt: null,
    beatAt: NOW,
    error: null,
    resultBytes: 0,
    where: "local",
    via: "configured",
    ...patch,
  }
}

interface Shim {
  /** By message id. A message with none is never answered, which is the card's first state. */
  verdicts: Record<string, Record<string, unknown>>
  storage: Record<string, unknown>
}

/** `chrome`, answering a verify with the verdict and the queue with the storage. */
async function shimMail(page: Page, shim: Shim): Promise<void> {
  await page.addInitScript(
    ({ verdicts, storage, now }) => {
      const noop = { addListener() {}, removeListener() {} }
      ;(window as unknown as { chrome: unknown }).chrome = {
        runtime: {
          sendMessage: async (message: { type: string; id?: string }) => {
            if (message.type !== "VERIFY_MESSAGE") {
              return { ok: false, error: `no stub for ${message.type}` }
            }
            const verdict = verdicts[message.id ?? ""]
            return verdict ? { ok: true, data: verdict } : new Promise(() => {})
          },
          onMessage: noop,
        },
        storage: {
          local: {
            get: async (keys: null | string | string[]) => {
              const wanted =
                keys === null ? Object.keys(storage) : Array.isArray(keys) ? keys : [keys]
              return Object.fromEntries(
                wanted.filter((k) => k in storage).map((k) => [k, storage[k]]),
              )
            },
          },
          onChanged: noop,
        },
      }
      Date.now = () => now
    },
    { ...shim, now: NOW },
  )
}

const CARD = "obsidion-invoice-card"
const msg = (stage: string): string => `msg-f:${stage}`
const UNSIGNED = { signed: false, aligned: false, amount: null, payee: null, parse: [] }

interface CardCase {
  stage: string
  label: string
  verdict?: Record<string, unknown>
  job?: Record<string, unknown>
  /** A finished proof as the queue stores it: one leaf, whose claim is all a card reads. */
  result?: Record<string, unknown>
}

const CARD_CASES: CardCase[] = [
  { stage: "ready", label: "verified, not proved yet", verdict: verdictFor(msg("ready")) },
  {
    stage: "proving",
    label: "verified, proving",
    verdict: verdictFor(msg("proving"), {
      amount: { value: INVOICE.total, currency: INVOICE.currency, source: "pdf" },
      payoutSource: "pdf",
    }),
    job: jobFor(msg("proving"), {
      status: "running",
      done: 1,
      total: 3,
      note: "proving",
      startedAt: NOW - 72_000,
    }),
  },
  {
    stage: "proved",
    label: "verified, proved",
    verdict: verdictFor(msg("proved")),
    job: jobFor(msg("proved"), {
      status: "done",
      done: 1,
      total: 1,
      note: "proof kept",
      startedAt: NOW - 290_000,
      finishedAt: NOW - 105_000,
      resultBytes: 86_000,
    }),
    result: { leaves: [{ claim: { candCount: 1, maxMinor: INVOICE.totalMinor.toString() } }] },
  },
  {
    stage: "stopped",
    label: "verified, proof stopped",
    verdict: verdictFor(msg("stopped")),
    job: jobFor(msg("stopped"), {
      status: "failed",
      startedAt: NOW - 200_000,
      finishedAt: NOW - 150_000,
      error: "the proving document stopped answering",
    }),
  },
  {
    stage: "unaligned",
    label: "signed by a mail platform",
    verdict: verdictFor(msg("unaligned"), { aligned: false, signingDomain: "mailer.example.net" }),
  },
  {
    stage: "altered",
    label: "altered after signing",
    verdict: verdictFor(msg("altered"), {
      ...UNSIGNED,
      outcome: "hash-mismatch",
      reason: "body hash did not verify",
      raw: {
        bytes: 4812,
        crlf: true,
        text: `From: ${INVOICE.from}\r\nTo: ${INVOICE.to}\r\nSubject: ${INVOICE.subject}\r\n`,
        truncated: false,
      },
    }),
  },
  {
    stage: "aged",
    label: "too old to check",
    verdict: verdictFor(msg("aged"), {
      ...UNSIGNED,
      outcome: "selector-missing",
      reason: `no key at ${INVOICE.selector}._domainkey.${INVOICE.domain}`,
    }),
  },
  { stage: "checking", label: "checking" },
]

function cardShim(): Shim {
  const verdicts: Shim["verdicts"] = {}
  const storage: Shim["storage"] = {}
  for (const { stage, verdict, job, result } of CARD_CASES) {
    if (verdict) verdicts[msg(stage)] = verdict
    if (job) storage[`prove.job.${msg(stage)}`] = job
    if (result) storage[`prove.result.${msg(stage)}`] = { id: msg(stage), ...result }
  }
  return { verdicts, storage }
}

/** A thread in Gmail's shape: `inThread.js` finds each message by its id and its laid-out body. */
function cardPage(): string {
  const messages = CARD_CASES.map(
    ({ stage, label }) => `
    <div class="msg" data-stage="${stage}">
      <p class="label">${label}</p>
      <div data-message-id="#${msg(stage)}">
        <div class="hdr"><span class="av">N</span><div><div class="who">${
          INVOICE.payee
        } Billing <span class="to">&lt;${
      INVOICE.from
    }&gt;</span></div><div class="to">to me</div></div></div>
        <div><div class="a3s"><p>Hello,</p><p>Please find attached our invoice ${
          INVOICE.reference
        } for consulting services in August. Payment is due within 14 days by SEPA transfer to the account named on the invoice.</p><p>Kind regards,<br>${
      INVOICE.payee
    }</p></div></div>
      </div>
    </div>`,
  ).join("")
  return `<!doctype html><html><head><meta charset="utf-8"><title>card</title>
<link rel="stylesheet" href="/content/inThread.css">
<style>
  body { margin: 0; background: #fff; color: #222; font: 14px/1.5 "Google Sans Text", Roboto, Arial, sans-serif; }
  .mail { max-width: 760px; margin: 0 auto; padding: 8px 24px 48px; }
  .msg { padding: 20px 0 28px; border-bottom: 1px solid #e0e0e0; }
  .label { margin: 0 0 14px; color: #999; font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; }
  .hdr { display: flex; gap: 12px; align-items: center; margin: 0 0 16px; }
  .av { width: 40px; height: 40px; border-radius: 50%; background: #c5221f; color: #fff; display: grid; place-items: center; font-weight: 500; }
  .who { font-weight: 700; } .to { color: #5f6368; font-size: 12px; font-weight: 400; }
  .a3s p { margin: 0 0 12px; }
  @media (max-width: 480px) { .mail { padding: 8px 12px 32px; } }
</style></head><body><div class="mail">${messages}</div>
<script src="/content/inThread.js"></script></body></html>`
}

async function withBrowser(run: (browser: Browser, origin: string) => Promise<void>) {
  const { server, origin } = await serve()
  const browser = await chromium.launch({
    channel: "chromium",
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  })
  try {
    await run(browser, origin)
  } finally {
    await browser.close()
    await new Promise((resolve) => server.close(resolve))
  }
}

const PAY_ID = msg("pay")

/** The pay page before the press: a proof under way, and one stopped at the service. */
const PAY_CASES: [string, Shim["storage"]][] = [
  [
    "proving",
    {
      "prove.index": [PAY_ID],
      [`prove.job.${PAY_ID}`]: jobFor(PAY_ID, {
        status: "running",
        done: 1,
        total: 2,
        note: "proving",
        startedAt: NOW - 48_000,
      }),
    },
  ],
  [
    "stopped-server",
    {
      "prover.config": { where: "remote", baseUrl: "http://localhost:8066" },
      "prove.index": [PAY_ID],
      [`prove.job.${PAY_ID}`]: jobFor(PAY_ID, {
        status: "failed",
        where: "remote",
        startedAt: NOW - 90_000,
        finishedAt: NOW - 30_000,
        error: "the proving service did not answer",
      }),
    },
  ],
]

// ---- a plain server over dist/, plus the card page --------------------------------------------

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
}

function serve(): Promise<{ server: Server; origin: string }> {
  const server = createServer((request, response) => {
    const pathname = new URL(request.url ?? "/", "http://x").pathname
    if (pathname === "/card.html") {
      response.writeHead(200, { "content-type": TYPES[".html"]! }).end(cardPage())
      return
    }
    const path = normalize(join(ROOT, pathname))
    if (!path.startsWith(ROOT) || !existsSync(path) || statSync(path).isDirectory()) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, {
      "content-type": TYPES[extname(path)] ?? "application/octet-stream",
    })
    createReadStream(path).pipe(response)
  })
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      const port = typeof address === "object" && address ? address.port : 0
      resolve({ server, origin: `http://127.0.0.1:${port}` })
    })
  })
}

async function settle(page: Page, selector: string, done: RegExp, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs
  let last = ""
  while (Date.now() < deadline) {
    const text = (await page.locator(selector).textContent()) ?? ""
    if (text !== last) {
      console.log(`  [${new Date().toISOString().slice(11, 19)}] ${selector} ${text}`)
      last = text
    }
    if (done.test(text)) return
    if (/stopped|unavailable|cannot|Could not/i.test(text)) throw new Error(`${selector}: ${text}`)
    await page.waitForTimeout(2_000)
  }
  throw new Error(`${selector} did not settle in ${timeoutMs}ms, last: ${last}`)
}

// ---- live ---------------------------------------------------------------------------------------

test("live: the chain, shot at each stage", async () => {
  test.skip(!LIVE, "SHOTS=live drives the real extension")
  const ext = await loadExtension()
  try {
    await stubGmailSession(
      ext,
      [
        { id: "demo-printed", raw: printedMessage().raw },
        { id: "demo-attached", raw: attachedMessage().raw },
      ],
      RECORDS,
    )
    await clearProvingQueue(ext)
    await ext.worker.evaluate(
      (url) =>
        chrome.offscreen.createDocument({
          url,
          reasons: ["WORKERS" as chrome.offscreen.Reason],
          justification: "screenshots",
        }),
      `prove.html?queue=1&threads=${THREADS}`,
    )

    const open = async (id: string) => {
      const page = await ext.context.newPage()
      page.on("pageerror", (e) => console.log(`  [page error] ${e.message}`))
      await page.goto(
        `chrome-extension://${ext.extensionId}/pay.html?threads=${THREADS}#${encodeURIComponent(
          id,
        )}`,
      )
      await expect(page.locator("#rows")).toBeVisible()
      await page.waitForTimeout(1_500)
      return page
    }

    const page = await open("demo-printed")
    await capturePay(page, "read")

    // A second message, so the popup has a queue with more than one thing in it.
    const pdf = await open("demo-attached")
    await capturePay(pdf, "read-pdf")
    await pdf.close()

    // One press: no service answers here, so the page proves the payout over its own delivery.
    await page.locator("#pay-service").click()
    await settle(page, "#prove-status", /^Invoice proved/, 20 * 60_000)
    await capturePay(page, "proved")
    await capturePopup(ext, "mid")

    await settle(page, "#payout-status", /^Payout proved/, 15 * 60_000)
    await capturePay(page, "joined")
    await page.locator("details").evaluate((d) => ((d as HTMLDetailsElement).open = true))
    await capturePay(page, "joined-open")
    await capturePopup(ext, "end")
  } finally {
    await ext.close()
  }
})

// ---- static -------------------------------------------------------------------------------------

const snapshots = (prefix: string): string[] =>
  existsSync(SNAP)
    ? readdirSync(SNAP)
        .filter((f) => f.startsWith(`${prefix}-`) && f.endsWith(".json"))
        .map((f) => f.slice(prefix.length + 1, -".json".length))
    : []

test("static: the pay page and the popup over the current build", async () => {
  test.skip(LIVE, "the live run shoots as it goes")
  const { server, origin } = await serve()
  const browser = await chromium.launch({
    channel: "chromium",
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  })
  try {
    for (const stage of snapshots("pay")) {
      const state = JSON.parse(readFileSync(join(SNAP, `pay-${stage}.json`), "utf8")) as PayState
      const page = await browser.newPage()
      await page.route(/\/assets\/pay-.*\.js$/, (route) => route.abort())
      await page.goto(`${origin}/pay.html`)
      await applyPayState(page, state)
      if (stage.endsWith("-open")) {
        await page.locator("details").evaluate((d) => ((d as HTMLDetailsElement).open = true))
      }
      await shoot(page, `pay-${stage}`, PAGE)
      await shootAction(page, `pay-${stage}`)
      await page.close()
    }

    const popups: [string, PopupFixture][] = snapshots("popup").map((stage) => [
      stage,
      JSON.parse(readFileSync(join(SNAP, `popup-${stage}.json`), "utf8")) as PopupFixture,
    ])
    if (popups.length === 0) popups.push(["fixture", fallbackPopup()])
    for (const [stage, fixture] of popups) {
      const page = await browser.newPage()
      await shimChrome(page, fixture)
      await page.goto(`${origin}/popup.html`)
      await expect(page.locator(".mx-digest")).toBeVisible()
      await page.waitForTimeout(400)
      await shoot(page, `popup-${stage}`, POPUP)
      await page.close()
    }
  } finally {
    await browser.close()
    await new Promise((resolve) => server.close(resolve))
  }
})

test("static: the card, the built content script in a Gmail-shaped thread", async () => {
  test.skip(LIVE, "the live run shoots as it goes")
  await withBrowser(async (browser, origin) => {
    const page = await browser.newPage()
    page.on("pageerror", (e) => console.log(`  [page error] ${e.message}`))
    await shimMail(page, cardShim())
    await page.goto(`${origin}/card.html`)
    await expect(page.locator(`.${CARD}[data-state="verified"]`)).toHaveCount(4)
    await page.waitForTimeout(400)
    const views: Record<string, Viewport> = {
      desktop: { width: 820, height: 900 },
      mobile: PAGE.mobile!,
    }
    for (const [label, size] of Object.entries(views)) {
      await page.setViewportSize(size)
      await page.evaluate(() => document.fonts.ready)
      await page.waitForTimeout(150)
      mkdirSync(OUT, { recursive: true })
      await page.screenshot({ path: join(OUT, `card-all-${TAG}-${label}.png`), fullPage: true })
      for (const { stage } of CARD_CASES) {
        const path = join(OUT, `card-${stage}-${TAG}-${label}.png`)
        await page.locator(`.msg[data-stage="${stage}"]`).screenshot({ path })
        console.log(`  shot ${path}`)
      }
    }
    const cards = await page.$$eval(`.${CARD}`, (nodes) =>
      nodes.map((node) => ({
        state: (node as HTMLElement).dataset.state,
        elements: node.querySelectorAll("*").length,
        text: (node as HTMLElement).innerText.replace(/\s+/g, " ").trim(),
      })),
    )
    console.log(JSON.stringify(cards, null, 2))
    await page.close()
  })
})

test("static: the pay page's actions, the built page script over a shim", async () => {
  test.skip(LIVE, "the live run shoots as it goes")
  await withBrowser(async (browser, origin) => {
    for (const [stage, storage] of PAY_CASES) {
      const page = await browser.newPage()
      page.on("pageerror", (e) => console.log(`  [page error] ${e.message}`))
      await shimMail(page, { verdicts: { [PAY_ID]: verdictFor(PAY_ID) }, storage })
      await page.goto(`${origin}/pay.html#${encodeURIComponent(PAY_ID)}`)
      await expect(page.locator("#rows")).toBeVisible()
      await page.waitForTimeout(400)
      const actions = await page.evaluate(() => ({
        header: document.querySelector(".hero")!.textContent!.replace(/\s+/g, " ").trim(),
        buttons: Array.from(document.querySelectorAll<HTMLButtonElement>("main button"))
          .filter((b) => !b.hidden && b.offsetParent !== null)
          .map((b) => `${b.id || b.className}: ${b.textContent}${b.disabled ? " [disabled]" : ""}`),
        secondary: document
          .querySelector<HTMLElement>(".secondary")!
          .innerText.replace(/\s+/g, " "),
      }))
      console.log(`  ${stage}: ${JSON.stringify(actions)}`)
      await shoot(page, `pay-script-${stage}`, PAGE)
      await shootAction(page, `pay-script-${stage}`)
      await page.close()
    }
  })
})
