import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { HoldingFeature, OxideBridge } from "@obsidion/core/oxide"
import type { Address, Hex, PublicClient } from "viem"
import { CONVERSION_ADAPTERS } from "../../../src/oxide/holdings/conversions/index.js"
import {
  assertRouteOnFeature,
  readHoldingRoute,
  UnsupportedHoldingError,
} from "../../../src/oxide/holdings/holdingDeployment.js"
import { buildMove, compileMove } from "../../../src/oxide/holdings/moveRoute.js"
import { termsAdapters } from "../../../src/oxide/holdings/terms.js"
import type { TermsAdapter } from "../../../src/oxide/holdings/terms.js"
import { erc4626BoundTerms } from "../../../src/oxide/holdings/terms/erc4626.js"
import { TERMS_ADAPTERS } from "../../../src/oxide/holdings/terms/index.js"
import {
  DAI,
  DAI_USDS,
  FEATURE,
  MAIN_PORTAL,
  HELD_PORTAL,
  USDS,
  USDS_VAULT,
  VAULT,
  WETH,
  converterChain,
  routeOf,
} from "./holdingFixtures.js"

const bridge = (underlying: Address, portal: Address) =>
  ({ underlying, token: underlying, portal, l2Token: "0x01" } as unknown as OxideBridge)

const yieldHolding: HoldingFeature = {
  id: "fea-vault-steakusds",
  kind: "yield",
  terms: "erc4626",
  conversion: "DaiUsds",
  base: bridge(DAI.toLowerCase() as Address, MAIN_PORTAL),
  held: bridge(VAULT, HELD_PORTAL),
}

const spotHolding: HoldingFeature = {
  id: "fea-token-weth",
  kind: "spot",
  conversion: "DaiUsds",
  base: bridge(DAI.toLowerCase() as Address, MAIN_PORTAL),
  held: bridge(WETH, HELD_PORTAL),
  pair: {},
}

function fakeChain(asset: Address = USDS) {
  const converter = converterChain()
  const client = {
    readContract: async (read: { address: Address; functionName: string }) => {
      if (read.address === VAULT && read.functionName === "asset") return asset
      return converter.readContract(read as never)
    },
  }
  return client as unknown as PublicClient
}

const read = (holding: HoldingFeature, terms = TERMS_ADAPTERS) =>
  readHoldingRoute(
    fakeChain(),
    { conversions: CONVERSION_ADAPTERS, terms },
    { chainId: 1n, executor: FEATURE, holding },
  )

const COMMITMENT = `0x${"01".repeat(32)}` as Hex

describe("readHoldingRoute", () => {
  it("binds a yield holding to the manifest's executor and adapters, and reads its asset", async () => {
    expect((await read(yieldHolding)).deployment).toEqual(USDS_VAULT)
  })

  it("reads a spot holding as its own asset, with no terms step", async () => {
    const route = await read(spotHolding)
    expect(route.deployment).toEqual({
      ...USDS_VAULT,
      kind: "spot",
      held: { portal: HELD_PORTAL, token: WETH, asset: WETH },
    })
    expect(route.terms.enter(1n)).toEqual([])
    expect(route.terms.exit.steps(1n)).toEqual([])
  })

  it("steps through the terms adapter it is given", async () => {
    const other = `0x${"ad".repeat(20)}` as Address
    const elsewhere: TermsAdapter = {
      kind: "erc4626",
      bind: async (client, _feature, chainId, holding) =>
        erc4626BoundTerms(client, chainId, other, {
          share: holding.held.underlying as Address,
          asset: USDS,
        }),
    }
    const route = await read(yieldHolding, termsAdapters(elsewhere))
    const { calls } = compileMove(route, {
      direction: "in",
      minOut: 1n,
      conversionMinOut: 1n,
      recipientCommitment: COMMITMENT,
    })
    expect(calls.find((c) => c.call === "erc4626Deposit")?.target).toBe(other)
  })

  it("refuses a yield holding whose terms have no implementation", async () => {
    const refused = read(yieldHolding, termsAdapters())
    await expect(refused).rejects.toThrow(UnsupportedHoldingError)
    await expect(refused).rejects.toThrow("terms erc4626 have no implementation")
  })
})

describe("assertRouteOnFeature", () => {
  const move = buildMove(routeOf(USDS_VAULT, DAI_USDS), {
    direction: "in",
    minOut: 1n,
    conversionMinOut: 1n,
    recipientCommitment: COMMITMENT,
    from: AztecAddress.fromBigIntUnsafe(1n),
    amount: 10n ** 18n,
    proverTip: 0n,
    relayerTip: 1n,
    recovery: { salt: new Fr(1n), account: `0x${"42".repeat(20)}` },
    nonce: `0x${"3e".repeat(32)}` as Hex,
  })
  const built = { executor: USDS_VAULT.executor, payload: move.payload }
  const stranger = `0x${"99".repeat(20)}` as Address

  it("takes a move the manifest's executor runs through its adapters", () => {
    expect(() => assertRouteOnFeature(built, FEATURE)).not.toThrow()
  })

  it("refuses another executor", () => {
    expect(() => assertRouteOnFeature({ ...built, executor: stranger }, FEATURE)).toThrow(
      "not the manifest's",
    )
  })

  it.each([
    { name: "funds", payload: { ...built.payload, remainderRecipient: stranger } },
    {
      name: "calls",
      payload: {
        ...built.payload,
        steps: [...built.payload.steps, { target: stranger, data: "0x" as Hex }],
      },
    },
  ])("refuses a route that $name a contract the manifest does not name", ({ payload }) => {
    expect(() => assertRouteOnFeature({ ...built, payload }, FEATURE)).toThrow(`pays ${stranger}`)
  })

  it("takes a send that pays its named payee", () => {
    const payload = { ...built.payload, remainderRecipient: stranger }
    expect(() => assertRouteOnFeature({ ...built, payload }, FEATURE, stranger)).not.toThrow()
  })
})
