import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { OxideBridge, PositionFeature } from "@obsidion/core/oxide"
import type { Address, Hex, PublicClient } from "viem"
import {
  assertRouteOnFeature,
  readVaultRouteDeployment,
} from "../../../src/oxide/positions/vaultDeployment.js"
import { buildVaultMove } from "../../../src/oxide/positions/vaultRoute.js"
import {
  DAI,
  DAI_USDS,
  FEATURE,
  MAIN_PORTAL,
  POSITION_PORTAL,
  USDS,
  USDS_VAULT,
  VAULT,
} from "./vaultFixtures.js"

const bridge = (underlying: Address, portal: Address) =>
  ({ underlying, token: underlying, portal, l2Token: "0x01" } as unknown as OxideBridge)

const position = (overrides: Partial<PositionFeature> = {}): PositionFeature => ({
  id: "fea-vault-steakusds",
  kind: "vault",
  conversion: "DaiUsds",
  main: bridge(DAI.toLowerCase() as Address, MAIN_PORTAL),
  position: bridge(VAULT, POSITION_PORTAL),
  ...overrides,
})

function fakeChain(asset: Address = USDS) {
  const client = {
    readContract: async ({ address, functionName }: { address: Address; functionName: string }) => {
      if (address === VAULT && functionName === "asset") return asset
      throw new Error(`unexpected read ${functionName} on ${address}`)
    },
  }
  return client as unknown as PublicClient
}

const read = (client: PublicClient, feature: PositionFeature) =>
  readVaultRouteDeployment(client, { chainId: 1n, executor: FEATURE, position: feature })

describe("readVaultRouteDeployment", () => {
  it("binds a vault to the manifest's executor and adapters, and reads its asset", async () => {
    expect(await read(fakeChain(), position())).toEqual(USDS_VAULT)
  })

  it("reads a token position as its own asset, with no read", async () => {
    const token = await read(fakeChain(), position({ kind: "token" }))
    expect(token).toEqual({ ...USDS_VAULT, kind: "token", vault: { address: VAULT, asset: VAULT } })
  })
})

describe("assertRouteOnFeature", () => {
  const move = buildVaultMove(USDS_VAULT, DAI_USDS, {
    direction: "in",
    minOut: 1n,
    conversionMinOut: 1n,
    recipientCommitment: `0x${"01".repeat(32)}` as Hex,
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
