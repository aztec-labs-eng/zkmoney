// What values an upgrade run: the pinned bridge's underlying for Main, the Savings asset and the
// share price. It demands nothing, and its Main token holds while the manifest is read again.
import { describe, expect, it } from "vitest"
import { memoryStore, type SavingsPrice } from "@obsidion/front-core"
import { upgradePricing } from "../../../../src/features/migration/upgradeRunAccount"
import { later } from "../../../../../front-core/test/engine/taskTable"
import { sandboxConfig } from "../../../support/seedBootConfig"

const DAI = `0x${"da".repeat(20)}`
const USDS = `0x${"5d".repeat(20)}`

async function pricing() {
  const config = await sandboxConfig()
  const tuple = later<{ token: string; underlying?: string }>("oxideTuple")
  const savings = later<{ assetAddress: string } | null>("savings")
  const price = memoryStore<SavingsPrice | null | undefined>(undefined)
  const store = upgradePricing(
    { config, chain: { oxideTuple: tuple.resource } as never },
    savings.resource as never,
    { price: price.readonly },
  )
  store.subscribe(() => {})
  return { config, tuple, savings, price, store }
}

describe("upgradePricing", () => {
  it("knows nothing until the tuple, Savings and the price are read", async () => {
    const { store } = await pricing()
    expect(store.get()).toMatchObject({
      mainToken: undefined,
      savingsToken: undefined,
      sharePrice: undefined,
    })
  })

  it("prices Main in the pinned underlying, Savings in its asset at the share price", async () => {
    const { config, tuple, savings, price, store } = await pricing()
    tuple.ready({ token: `0x${"aa".repeat(20)}`, underlying: DAI })
    savings.ready({ assetAddress: USDS })
    price.set({ sharePrice: 2n, readAt: 1 })
    expect(store.get()).toMatchObject({ mainToken: DAI, savingsToken: USDS, sharePrice: 2n })
    const main = `migration/${config.oxideProfile.portal.toLowerCase()}/1`
    expect(store.get().runToken?.(main)).toBe(DAI)
    expect(store.get().runToken?.("migration/0xsavings/1")).toBe(USDS)
  })

  it("takes the bridge's token where it names no underlying", async () => {
    const { tuple, store } = await pricing()
    tuple.ready({ token: DAI })
    expect(store.get().mainToken).toBe(DAI)
  })

  it("settles once the tuple and Savings answer, and the share price where Savings exists", async () => {
    const { tuple, savings, price, store } = await pricing()
    tuple.ready({ token: DAI })
    savings.ready({ assetAddress: USDS })
    expect(store.get().settled).toBe(false)
    price.set(null)
    expect(store.get().settled).toBe(true)
    savings.ready(null)
    price.set(undefined)
    expect(store.get().settled).toBe(true)
  })

  it("leaves Savings unpriced where the profile has none", async () => {
    const { savings, store } = await pricing()
    savings.ready(null)
    expect(store.get()).toMatchObject({ savingsToken: undefined })
  })
})
