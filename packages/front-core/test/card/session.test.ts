import { expect, it, vi } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import { createCardSession } from "../../src/engine/runtime/cardSession"
import { createCardQueries } from "../../src/engine/card/queries"
import { createCardGateway, type CardSession } from "../../src/engine/card/gateway"
import { memoryStore } from "../../src/engine/store/store"
import { queries } from "../../src/engine/runtime/query"
import { ed25519 } from "@noble/curves/ed25519"
import { cardBase64, cardChallengeBytes } from "../../src/engine/card/wire"

it("refreshes past fifteen minutes through a Service without replacing subscribed Queries", async () => {
  vi.useFakeTimers()
  const server = new Uint8Array(32).fill(1)
  const seed = new Uint8Array(32).fill(2)
  const signer = {
    publicKey: ed25519.getPublicKey(seed),
    sign: (bytes: Uint8Array) => ed25519.sign(bytes, seed),
  }
  let sessions = 0
  const tokens: string[] = []
  const initial: CardSession = {
    token: "initial",
    expiresIn: 900,
    holderId: "holder",
    authVersion: "1",
    generationId: "generation",
    generation: "1",
    profile: "initial_v1",
  }
  const gateway = createCardGateway(
    {
      url: "https://card.example",
      audience: "wallet",
      chain: "31337",
      program: "program",
      signingPublicKey: ed25519.getPublicKey(server),
    },
    (async (url, init) => {
      const path = new URL(String(url)).pathname
      if (path === "/card/auth/challenge") {
        const challenge = {
          ...JSON.parse(String(init?.body)),
          version: 1,
          audience: "wallet",
          chain: "31337",
          nonce: "nonce",
          expires: String(Math.floor(Date.now() / 1000) + 200),
        }
        return Response.json({
          challenge,
          signature: cardBase64(ed25519.sign(cardChallengeBytes(challenge), server)),
        })
      }
      if (path === "/card/auth/session")
        return Response.json({ ...initial, token: `renewed-${++sessions}` })
      tokens.push(new Headers(init?.headers).get("Authorization") ?? "")
      return Response.json({ transactions: [] })
    }) as typeof fetch,
    () => Date.now(),
  )
  const pace = createPace()
  const session = createCardSession(gateway, {
    initial,
    signer,
    account: cardBase64(new Uint8Array(20)),
    program: "program",
  })
  const visible = memoryStore(true)
  const query = queries({ pace, visible: visible.readonly, now: () => Date.now() })
  const card = createCardQueries(query, gateway, session)
  const original = card.history
  const off = original.subscribe(() => {})
  try {
    await original.read()
    await vi.advanceTimersByTimeAsync(901_000)
    await original.read()
    expect(card.history).toBe(original)
    expect(sessions).toBe(1)
    const initialAuthorization = ["Bearer", initial.token].join(" ")
    expect(tokens).toContain(initialAuthorization)
    expect(tokens.some((token) => token !== initialAuthorization)).toBe(true)
    session.close()
    await vi.advanceTimersByTimeAsync(1_800_000)
    expect(sessions).toBe(1)
  } finally {
    off()
    session.close()
    vi.useRealTimers()
  }
})
