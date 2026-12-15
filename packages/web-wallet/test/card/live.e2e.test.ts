// @vitest-environment node
/**
 * Live check of the wallet's card modules against a running Card API and fake provider. Skipped
 * unless CARD_LIVE_API is set. It also needs CARD_LIVE_SIM (fake provider URL), CARD_LIVE_AUTH_PRIV
 * (hex secp256k1 key of a registered card auth key) and CARD_LIVE_CARD_ID. The client's clock
 * follows GET {CARD_LIVE_SIM}/sim/clock.
 */
import { describe, expect, it } from "vitest"
import { createCardApi } from "../../src/card/cardApi"
import { authKeyFromPrivate } from "../../src/card/derivations"

const env = process.env
const live = env.CARD_LIVE_API ? describe : describe.skip

live("card live e2e", () => {
  const need = (name: string) => {
    const v = env[name]
    if (!v) throw new Error(`${name} is not set`)
    return v
  }
  /**
   * The Card API follows the L2 clock, which runs ahead of the wall clock after time warps, and it
   * refuses an auth skew over 120 s. So the client's clock is the server's, read once, plus the
   * wall time that has passed since.
   */
  // The API follows the L2 clock, which runs faster than the wall clock on a local network. Read it again every
  // 2 s so the auth time stays within the API's 120 s window.
  const serverClock = async () => {
    const url = `${need("CARD_LIVE_SIM").replace(/\/$/, "")}/sim/clock`
    let now = ((await (await fetch(url)).json()) as { now: number }).now
    let read = Date.now()
    const timer = setInterval(() => {
      void fetch(url)
        .then((r) => r.json() as Promise<{ now: number }>)
        .then((c) => {
          now = c.now
          read = Date.now()
        })
        .catch(() => {})
    }, 2000)
    timer.unref?.()
    return () => Math.floor(now + (Date.now() - read) / 1000)
  }
  const client = async () =>
    createCardApi({
      baseUrl: need("CARD_LIVE_API").replace(/\/$/, ""),
      nowSeconds: await serverClock(),
      fetch: (url, init) => fetch(url, init),
      key: await authKeyFromPrivate(need("CARD_LIVE_AUTH_PRIV")),
    })
  const card = async (api: Awaited<ReturnType<typeof client>>) => {
    const found = (await api.cards.list()).cards.find((c) => c.id === need("CARD_LIVE_CARD_ID"))
    if (!found) throw new Error("the card is not in GET /v1/cards")
    return found
  }

  it("reads the config, the funded Vault, the card, locks and unlocks it, and lists settled history", async () => {
    const api = await client()
    const config = await api.config()
    expect(config.token && config.batcher && config.signerRegistry).toBeTruthy()

    expect(BigInt((await api.vault()).finalDeposits)).toBeGreaterThan(0n)

    const before = await card(api)
    expect(before.status).toBe("active")
    expect(before.userLocked).toBe(false)

    await api.cards.lock(before.id)
    const locked = await card(api)
    expect(locked.userLocked || locked.status === "locked").toBe(true)

    await api.cards.unlock(before.id)
    const after = await card(api)
    expect(after.status).toBe("active")
    expect(after.userLocked).toBe(false)

    const { transactions } = await api.transactions()
    expect(transactions.some((t) => t.status === "settled")).toBe(true)
  })
})
