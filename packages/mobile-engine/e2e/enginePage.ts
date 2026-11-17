/**
 * The app's half of the bridge for the engine page in Chromium: a state sink and a signer over the
 * virtual passkey, the page's requests, and what each run records (README.md).
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"
import { expect, type BrowserContext, type Page } from "@playwright/test"

export const PAGE = process.env.ENGINE_PAGE_URL ?? "http://localhost:5498"
export const WALLET = process.env.WALLET_URL ?? "http://localhost:5499"
export const NODE = "http://localhost:8080"
const OUT = process.env.EVIDENCE_DIR ?? "test-results/evidence"

/** One run's evidence, written to `<EVIDENCE_DIR>/<name>.json` on every note. */
export function evidence(name: string) {
  mkdirSync(OUT, { recursive: true })
  const notes: Record<string, unknown> = {}
  const note = (key: string, value: unknown) => {
    notes[key] = value
    writeFileSync(`${OUT}/${name}.json`, JSON.stringify(notes, null, 2))
    console.log(`[evidence] ${key}: ${JSON.stringify(value).slice(0, 400)}`)
  }
  const run = {
    note,
    /** The phase each page log line and node request is filed under. */
    phase: "setup",
    rpc: {} as Record<string, Record<string, number>>,
    logs: {} as Record<string, string[]>,
    /** Files every node request and page log line of `page` under the current phase. */
    watch(context: BrowserContext, page: Page) {
      context.on("request", (request) => {
        if (request.method() !== "POST" || !request.url().startsWith(NODE)) return
        let body: unknown
        try {
          body = JSON.parse(request.postData() ?? "null")
        } catch {
          return
        }
        for (const call of Array.isArray(body) ? body : [body]) {
          const method = (call as { method?: string } | null)?.method
          if (!method) continue
          const counts = (run.rpc[run.phase] ??= {})
          counts[method] = (counts[method] ?? 0) + 1
        }
      })
      page.on("console", (msg) => {
        const text = msg.text()
        appendFileSync(`${OUT}/${name}-console.log`, `[${run.phase}] ${msg.type()} ${text}\n`)
        if (/subscri|registration gate|L1ToL2|membership/i.test(text))
          (run.logs[run.phase] ??= []).push(text.slice(0, 300))
      })
    },
  }
  return run
}
export type Evidence = ReturnType<typeof evidence>

export interface Batch {
  who: string
  phase: string
  entry?: string
  target?: string
  tx: string
}

/**
 * Each batch a page sent: the entry call its PXE simulated last before the send, named from the
 * ClaimFPC's selectors, and the hash.
 */
export function trackBatches(
  page: Page,
  who: string,
  run: Evidence,
  selectors: Record<string, string>,
  batches: Batch[],
) {
  let simulated: { entry: string; target: string } | undefined
  page.on("console", (msg) => {
    const text = msg.text()
    const sim =
      /Simulating transaction execution request to (0x[0-9a-f]{8}) at (0x[0-9a-f]{64})/.exec(text)
    if (sim) simulated = { entry: selectors[sim[1]!] ?? sim[1]!, target: sim[2]! }
    const sent = /Sent transaction (0x[0-9a-f]{64})/.exec(text)
    if (!sent) return
    batches.push({ who, phase: run.phase, ...simulated, tx: sent[1]! })
    simulated = undefined
    run.note("batches", batches)
  })
}

/**
 * Hosts the page as the app does: state lands in `__state`, and a sign request asks the passkey
 * that signed in, counted in `__signs`.
 */
async function hostThePage(page: Page) {
  await page.addInitScript(() => {
    const hex = (b: ArrayBuffer) =>
      [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("")
    const scope = window as unknown as Record<string, unknown>
    scope.webkit = {
      messageHandlers: {
        zkmEngine: {
          async postMessage(message: { kind: string; body: string }) {
            if (message.kind === "state") {
              scope.__state = JSON.parse(message.body)
              return null
            }
            if (message.kind === "sign") {
              scope.__signs = ((scope.__signs as number | undefined) ?? 0) + 1
              const challenge = new Uint8Array(
                message.body.match(/../g)!.map((h) => parseInt(h, 16)),
              )
              const signedIn = scope.__credential as ArrayBuffer | undefined
              const cred = (await navigator.credentials.get({
                publicKey: {
                  challenge,
                  rpId: "localhost",
                  userVerification: "required",
                  ...(signedIn && { allowCredentials: [{ type: "public-key", id: signedIn }] }),
                },
              })) as PublicKeyCredential
              const r = cred.response as AuthenticatorAssertionResponse
              return JSON.stringify({
                authenticatorData: hex(r.authenticatorData),
                clientDataJSON: hex(r.clientDataJSON),
                signature: hex(r.signature),
              })
            }
            throw new Error(`no host handler for ${message.kind}`)
          },
        },
      },
    }
  })
}

export type Reply<T> =
  | { ok: true; value: T }
  | { ok: false; failure: { code: string; detail?: string } }

export async function ask<T>(page: Page, method: string, params: unknown): Promise<Reply<T>> {
  const text = await page.evaluate(
    ([m, p]) =>
      (
        window as unknown as { zkmEngine: { request(m: string, p: string): Promise<string> } }
      ).zkmEngine.request(m, p),
    [method, JSON.stringify(params)] as const,
  )
  return JSON.parse(text) as Reply<T>
}

export interface PageState {
  wallet: string
  failure?: unknown
  prover?: string
  account?: {
    address: string
    tag?: string
    balance?: { atomic: string; complete: boolean }
    activity?: { items: { id: string; kind: string; state?: string; tx?: { hash: string } }[] }
    withdraw?: { flow?: WithdrawFlow }
  }
}

/** The part of the page's withdraw flow a burn is checked by. */
export interface WithdrawFlow {
  flowId: string
  step: string
  recipient?: { address: string; screening: { status: string } }
  failure?: { code: string; detail?: string }
  beat?: string
  localId?: string
  view: {
    canMax: boolean
    pricing: boolean
    valid: boolean
    burnAtomic?: string
    feeAtomic?: string
    receivedAtomic?: string
    unsendable?: string
  }
}

export const stateOf = (page: Page) =>
  page.evaluate(() => (window as unknown as { __state?: unknown }).__state) as Promise<
    PageState | undefined
  >

/** The passkey prompts the page has asked the app for. */
export const signsOf = async (page: Page) =>
  (await page.evaluate(() => (window as unknown as { __signs?: number }).__signs)) ?? 0

/** Opens the page as the app hosts it and waits for its wallet. */
export async function boot(page: Page) {
  await hostThePage(page)
  await page.goto(PAGE)
  await expect
    .poll(async () => (await stateOf(page))?.wallet, { timeout: 300_000, intervals: [2_000] })
    .toBe("ready")
  return stateOf(page)
}

/**
 * Signs in with a passkey of the virtual authenticator, as the app hands the page its answer.
 * `credentialId` (base64) picks the passkey. `masterKey` stands in for the PRF output a restored
 * credential no longer gives: the page derives the master key as the field element of those bytes,
 * so a master key's own bytes derive itself.
 */
export async function signIn(
  page: Page,
  opts: { credentialId?: string; masterKey?: string } = {},
): Promise<Reply<{ address: string; tag?: string }>> {
  return page.evaluate(async ({ credentialId, masterKey }) => {
    const hex = (b: ArrayBuffer | null | undefined) =>
      b ? [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("") : undefined
    const req = (await (await fetch("/passkey.json")).json()) as {
      rpId: string
      prfFirstSalt: number[]
      prfSecondSalt: number[]
    }
    const id = credentialId
      ? Uint8Array.from(atob(credentialId), (c) => c.charCodeAt(0))
      : undefined
    const cred = (await navigator.credentials.get({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rpId: req.rpId,
        userVerification: "required",
        ...(id && { allowCredentials: [{ type: "public-key", id }] }),
        extensions: {
          prf: {
            eval: {
              first: new Uint8Array(req.prfFirstSalt),
              second: new Uint8Array(req.prfSecondSalt),
            },
          },
        } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential
    ;(window as unknown as { __credential?: ArrayBuffer }).__credential = cred.rawId
    const r = cred.response as AuthenticatorAssertionResponse
    const prf = (
      cred.getClientExtensionResults() as {
        prf?: { results?: { first?: ArrayBuffer; second?: ArrayBuffer } }
      }
    ).prf?.results
    const assertion = {
      credentialId: cred.id,
      userHandle: hex(r.userHandle),
      authenticatorData: hex(r.authenticatorData),
      clientDataJSON: hex(r.clientDataJSON),
      signature: hex(r.signature),
      prfFirst: masterKey ? masterKey.replace(/^0x/, "") : hex(prf?.first),
      prfSecond: masterKey ? undefined : hex(prf?.second),
      attachment: cred.authenticatorAttachment ?? undefined,
    }
    const engine = (
      window as unknown as { zkmEngine: { request(m: string, p: string): Promise<string> } }
    ).zkmEngine
    return JSON.parse(await engine.request("signIn", JSON.stringify(assertion))) as Reply<{
      address: string
      tag?: string
    }>
  }, opts)
}

/** Waits for the signed-in account's first complete balance above zero, in atomic units. */
export async function startingBalance(page: Page): Promise<bigint> {
  await expect
    .poll(
      async () => {
        const b = (await stateOf(page))?.account?.balance
        return Boolean(b && b.complete && BigInt(b.atomic) > 0n)
      },
      { timeout: 600_000, intervals: [5_000] },
    )
    .toBe(true)
  return BigInt((await stateOf(page))!.account!.balance!.atomic)
}

async function receipt(txHash: string) {
  const res = await fetch(NODE, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "node_getTxReceipt", params: [txHash] }),
  })
  return ((await res.json()) as { result?: Record<string, unknown> }).result
}

/** Waits for a transaction to land and returns its receipt. */
export async function mined(txHash: string) {
  let last: Record<string, unknown> | undefined
  await expect
    .poll(
      async () => {
        last = await receipt(txHash)
        return last?.status
      },
      { timeout: 600_000, intervals: [5_000] },
    )
    .toMatch(/success|mined|checkpointed|proven|finalized/i)
  return last
}

/** Waits for the page's own activity to settle the payment of `txHash`. */
export async function settledOn(page: Page, txHash: string) {
  await expect
    .poll(
      async () =>
        (await stateOf(page))?.account?.activity?.items.find((i) => i.tx?.hash === txHash)?.state,
      { timeout: 600_000, intervals: [3_000] },
    )
    .toBe("success")
}

/** A signed request, retried while the page still settles the payment before it. */
export async function pay<T>(page: Page, method: string, params: unknown): Promise<Reply<T>> {
  for (let i = 0; ; i++) {
    const reply = await ask<T>(page, method, params)
    if (reply.ok || reply.failure.code !== "operation.running" || i > 60) return reply
    await page.waitForTimeout(5_000)
  }
}

const flowOf = async (page: Page) => (await stateOf(page))?.account?.withdraw?.flow

/**
 * Opens the page's withdraw flow on `recipient`, types `amount` DAI and opens the review, then
 * waits until the review can be confirmed: the recipient screened compliant and the fee priced.
 */
export async function reviewWithdrawal(page: Page, recipient: string, amount: string) {
  const opened = await ask<{ flowId: string }>(page, "withdrawOpen", {
    entry: { recipient, atAmount: true },
  })
  if (!opened.ok) throw new Error(`withdrawOpen failed: ${JSON.stringify(opened.failure)}`)
  const { flowId } = opened.value
  const move = async (event: unknown) => {
    const moved = await ask(page, "withdrawEvent", { flowId, event })
    if (!moved.ok) throw new Error(`withdrawEvent failed: ${JSON.stringify(moved.failure)}`)
  }
  await expect
    .poll(async () => (await flowOf(page))?.view.canMax, { timeout: 300_000, intervals: [2_000] })
    .toBe(true)
  await move({ type: "typed", text: amount, side: "from" })
  await move({ type: "review" })
  await expect
    .poll(
      async () => {
        const flow = await flowOf(page)
        return flow && !flow.view.pricing && flow.view.valid && flow.recipient?.screening.status
      },
      { timeout: 300_000, intervals: [2_000] },
    )
    .toBe("compliant")
  return (await flowOf(page))!
}

/** Waits for the flow's burn to reach its block, and fails on a burn the flow reports failed. */
export async function burnLanded(page: Page) {
  await expect
    .poll(
      async () => {
        const flow = await flowOf(page)
        if (flow?.failure) throw new Error(`the burn failed: ${JSON.stringify(flow.failure)}`)
        return flow && !flow.beat && flow.localId
      },
      { timeout: 600_000, intervals: [3_000] },
    )
    .toMatch(/./)
  return (await flowOf(page))!
}
