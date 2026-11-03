import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { OxideBridge, PositionFeature } from "@obsidion/core/oxide"
import type { Address, Hex, PublicClient } from "viem"
import {
  UnsupportedVaultPositionError,
  assertRouteOnFeature,
  readVaultRouteDeployment,
} from "../../../src/oxide/positions/vaultDeployment.js"
import { buildVaultMove } from "../../../src/oxide/positions/vaultRoute.js"
import {
  DAI,
  DAI_VAULT,
  FEATURE,
  MAIN_PORTAL,
  POSITION_PORTAL,
  SKY_CONVERTER_ADAPTER,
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

/** A vault of `asset` and a Sky converter of `converterDai` to USDS. */
function fakeChain({ asset = USDS, converterDai = DAI } = {}) {
  const reads: string[] = []
  const client = {
    readContract: async ({ address, functionName }: { address: Address; functionName: string }) => {
      reads.push(functionName)
      if (address === VAULT && functionName === "asset") return asset
      if (address === SKY_CONVERTER_ADAPTER && functionName === "DAI") return converterDai
      if (address === SKY_CONVERTER_ADAPTER && functionName === "USDS") return USDS
      throw new Error(`unexpected read ${functionName} on ${address}`)
    },
  }
  return { client: client as unknown as PublicClient, reads }
}

const read = (client: PublicClient, feature: PositionFeature) =>
  readVaultRouteDeployment(client, { chainId: 1n, executor: FEATURE, position: feature })

describe("readVaultRouteDeployment", () => {
  it("binds a USDS vault to the manifest's executor, adapters and Sky converter", async () => {
    expect(await read(fakeChain().client, position())).toEqual(USDS_VAULT)
  })

  it("binds a DAI vault without reading the converter", async () => {
    const { client, reads } = fakeChain({ asset: DAI })
    expect(await read(client, position({ conversion: "None" }))).toEqual(DAI_VAULT)
    expect(reads).toEqual(["asset"])
  })

  it.each([
    { name: "a token position", feature: position({ kind: "token" }), reason: "not a vault" },
    { name: "a PSM conversion", feature: position({ conversion: "Psm" }), reason: "has no route" },
  ])("refuses $name", async ({ feature, reason }) => {
    const refused = read(fakeChain().client, feature)
    await expect(refused).rejects.toThrow(UnsupportedVaultPositionError)
    await expect(refused).rejects.toThrow(reason)
  })

  it("refuses a Sky converter that does not take Main's DAI", async () => {
    const { client } = fakeChain({ converterDai: USDS })
    await expect(read(client, position())).rejects.toThrow(`takes ${USDS}, not Main's`)
  })
})

describe("assertRouteOnFeature", () => {
  const built = buildVaultMove(USDS_VAULT, {
    direction: "in",
    minOut: 1n,
    recipientCommitment: `0x${"01".repeat(32)}` as Hex,
    relayerTip: 1n,
    recovery: { salt: new Fr(1n), account: `0x${"42".repeat(20)}` },
  })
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
})
