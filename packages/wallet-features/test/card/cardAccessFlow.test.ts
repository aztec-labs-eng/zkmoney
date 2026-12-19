import { afterEach, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { deriveCardAuth } from "@obsidion/sdk/card"
import { WebAuthnAlphaAuthProvider } from "@obsidion/sdk"
import { createPace } from "@obsidion/core/cadence"
import {
  cardBase64,
  cardChallengeBytes,
  memoryBackend,
  openDatabase,
  memoryStore,
  queries,
  type IdentityView,
} from "@obsidion/front-core/headless"
import { openCardAccessFlow } from "../../src/flows/card/cardAccessFlow"
import type { AccountKeys } from "../../src/flows/backupPasskey/accountKeys"

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.useRealTimers()
})
function fixture() {
  vi.useFakeTimers()
  const server = deriveCardAuth(new Fr(8), { profile: "initial_v1" })
  cleanups.push(server.destroy)
  const controller = new AbortController()
  cleanups.push(() => controller.abort())
  const db = openDatabase(memoryBackend())
  const now = () => 100_000
  const visible = memoryStore(true)
  const query = queries({ pace: createPace(), visible, now })
  const identity = Object.assign(
    memoryStore<IdentityView>({
      value: { address: `0x${"2".repeat(64)}`, claimedAt: 0 },
      loaded: true,
      failed: false,
    }).readonly,
    { ready: Promise.resolve() },
  )
  const accountKeys = query<[string], AccountKeys | "unverified">("test.keys", {
    load: async () => ({
      rows: [],
      authKeyCount: 1,
      owner: `0x${"1".repeat(40)}`,
      session: "test",
    }),
  })
  // The fake server accepts this structural assertion. Production proof verification has separate shared-crypto tests.
  const ceremony = vi.fn(async (challenge: Buffer) => ({
    signature: new Uint8Array(64).fill(1),
    authenticatorData: new Uint8Array(37),
    clientDataJSON: new TextEncoder().encode(
      JSON.stringify({
        type: "webauthn.get",
        challenge: challenge.toString("base64url"),
        origin: "https://wallet.example",
      }),
    ),
  }))
  const provider = new WebAuthnAlphaAuthProvider(Buffer.alloc(32, 1), Buffer.alloc(32, 2), ceremony)
  const sessionResponse = {
    token: "test",
    expiresIn: 900,
    holderId: "holder",
    authVersion: "1",
    generationId: "generation",
    generation: "1",
    profile: "initial_v1",
  }
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    const path = new URL(String(url)).pathname
    if (path === "/card/auth/challenge") {
      const challenge = {
        ...JSON.parse(String(init?.body)),
        version: 1,
        audience: "wallet",
        chain: "31337",
        nonce: cardBase64(new Uint8Array(32).fill(1)),
        expires: "200",
      }
      return Response.json({
        challenge,
        signature: cardBase64(server.sign(cardChallengeBytes(challenge))),
      })
    }
    if (path === "/card/auth/authority")
      return Response.json({ status: "bound", ...sessionResponse })
    if (path === "/card/auth/session") return Response.json(sessionResponse)
    return new Response("", { status: 503 })
  })
  const flow = openCardAccessFlow(
    { identity, accountKeys, db, page: { now } },
    {
      url: "https://card.example",
      program: "program",
      audience: "wallet",
      chain: "31337",
      signingPublicKey: server.publicKey,
    },
    fetcher,
    {
      requestRef: () => "request",
      auth: { sessionKeys: async () => ({ secretKey: new Fr(42), authProvider: provider }) },
      query,
    },
  )
  flow.start(controller.signal)
  return { flow, controller, ceremony, fetcher, sessionResponse }
}

it("replaces screen-owned access on reconnect and releases its renewal on abort", async () => {
  const f = fixture()
  const baseline = vi.getTimerCount()
  await f.flow.connect()
  expect(f.flow.connection.get()).toBe("ready")
  expect(vi.getTimerCount()).toBe(baseline + 1)
  await expect(f.flow.snapshot!.read()).rejects.toMatchObject({ code: "card.requestFailed" })
  await f.flow.connect()
  expect(f.flow.connection.get()).toBe("ready")
  expect(f.ceremony).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(baseline + 1)
  f.controller.abort()
  expect(vi.getTimerCount()).toBe(baseline)
  expect(f.flow.snapshot).toBeUndefined()
})

it("disposes a connection that arrives after the screen aborts", async () => {
  const f = fixture()
  let finish!: (response: Response) => void
  const original = f.fetcher.getMockImplementation()!
  f.fetcher.mockImplementation(async (url, init) =>
    new URL(String(url)).pathname === "/card/auth/session"
      ? new Promise<Response>((resolve) => {
          finish = resolve
        })
      : original(url, init),
  )
  const baseline = vi.getTimerCount()
  const connection = f.flow.connect()
  await vi.waitFor(() => expect(finish).toBeDefined())
  f.controller.abort()
  finish(Response.json(f.sessionResponse))
  await connection
  expect(f.flow.connection.get()).not.toBe("ready")
  expect(f.flow.snapshot).toBeUndefined()
  expect(vi.getTimerCount()).toBe(baseline)
})
