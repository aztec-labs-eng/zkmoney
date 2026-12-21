// @vitest-environment node
/** A trade sheet's burn: what a price that moved past the reviewed floor does to the quote. */
import { describe, expect, it, vi } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import type { MoveQuote, QueryEntry } from "@obsidion/front-core/headless"
import { openInvestTradeFlow } from "../../../src/flows/invest/investTradeFlow"

const REQUEST = { asset: "eth", direction: "in", amount: 100n } as const
const QUOTE = { conversionOut: 29n } as MoveQuote

/** A session whose burn `send` answers, with each quote entry it hands out. */
function session(send: () => Promise<unknown>) {
  const refresh = vi.fn()
  const investTradeQuote = vi.fn(() => ({ refresh } as unknown as QueryEntry<MoveQuote>))
  const moves = { add: vi.fn(send), withdraw: vi.fn(send) }
  return {
    refresh,
    investTradeQuote,
    moves,
    parts: {
      moveCommands: { ready: async () => moves },
      investTradeQuote,
    } as unknown as Parameters<typeof openInvestTradeFlow>[0],
  }
}

const reviewed = (parts: Parameters<typeof openInvestTradeFlow>[0], requote: () => void) => {
  const flow = openInvestTradeFlow(parts, () => ({
    requote,
    cancelled: () => false,
    failed: () => {},
  }))
  flow.review()
  return flow
}

describe("openInvestTradeFlow", () => {
  it("loads the order's quote again, past its cache, before the review shows it", async () => {
    const { parts, refresh, investTradeQuote } = session(async () => {
      throw new WalletError("move.quoteChanged", "moved")
    })
    const requote = vi.fn(() => expect(refresh).toHaveBeenCalledOnce())
    const flow = reviewed(parts, requote)

    expect(await flow.confirm(REQUEST, QUOTE)).toBe(false)
    expect(investTradeQuote).toHaveBeenCalledWith(REQUEST)
    expect(requote).toHaveBeenCalledOnce()
    expect(flow.state.get()).toEqual({ phase: "review", requoted: true })
  })

  it("leaves the quote cached when the burn goes out or fails for another reason", async () => {
    for (const send of [async () => {}, async () => Promise.reject(new Error("rpc"))]) {
      const { parts, refresh } = session(send)
      const requote = vi.fn()
      await reviewed(parts, requote).confirm(REQUEST, QUOTE)
      expect(refresh).not.toHaveBeenCalled()
      expect(requote).not.toHaveBeenCalled()
    }
  })
})
