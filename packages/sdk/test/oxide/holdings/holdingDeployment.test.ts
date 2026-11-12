import { describe, expect, it } from "vitest"
import { adapters, withdrawalRoute } from "@oxide/l1-contracts/multi_step/index.js"
import type { MultiStepPayload } from "@oxide/l1-contracts/multi_step/index.js"
import type { Address, Hex } from "viem"
import {
  assertRouteOnExecutor,
  readHoldingDeployment,
} from "../../../src/oxide/holdings/holdingDeployment.js"
import {
  ERC4626_ADAPTER,
  EXECUTOR,
  MULTI_STEP,
  PORTAL_DEPOSIT_ADAPTER,
  USDS,
  USDS_VAULT,
  VAULT,
  vaultHolding,
} from "./holdingFixtures.js"

describe("readHoldingDeployment", () => {
  it("binds a vault to the manifest's executor and bridges, and reads its chain and asset", async () => {
    const client = {
      getChainId: async () => 1,
      readContract: async (read: { address: Address; functionName: string }) => {
        if (read.address === VAULT && read.functionName === "asset") return USDS.toLowerCase()
        throw new Error(`unexpected read ${read.functionName} on ${read.address}`)
      },
    }
    expect(await readHoldingDeployment(client as never, vaultHolding("DaiUsds"))).toEqual(
      USDS_VAULT,
    )
  })
})

describe("assertRouteOnExecutor", () => {
  const { erc4626, portalDeposit } = adapters({
    chainId: 1n,
    configs: {
      erc4626: { address: ERC4626_ADAPTER },
      portalDeposit: { address: PORTAL_DEPOSIT_ADAPTER },
    },
  })
  const route = withdrawalRoute({ token: USDS }).remainder((lane) =>
    lane.step(erc4626.deposit({ vault: { asset: USDS, share: VAULT }, minOut: 1n })).end(
      portalDeposit.deposit({
        portal: { address: USDS_VAULT.held.portal, asset: VAULT },
        recipientCommitment: `0x${"01".repeat(32)}`,
      }),
    ),
  )
  const payload: MultiStepPayload = {
    relayerTip: 1n,
    recoveryCommitment: `0x${"02".repeat(32)}`,
    remainderRecipient: route.remainderRecipient!,
    transfers: route.transfers,
    steps: route.steps,
  }
  const stranger = `0x${"99".repeat(20)}` as Address

  it("takes a move the manifest's executor runs through its adapters", () => {
    expect(() => assertRouteOnExecutor({ executor: EXECUTOR, payload }, MULTI_STEP)).not.toThrow()
  })

  it.each([
    { name: "another executor", executor: stranger, payload },
    {
      name: "funds to a stranger",
      executor: EXECUTOR,
      payload: { ...payload, remainderRecipient: stranger },
    },
    {
      name: "a call to a stranger",
      executor: EXECUTOR,
      payload: { ...payload, steps: [...payload.steps, { target: stranger, data: "0x" as Hex }] },
    },
    {
      name: "a transfer to a stranger",
      executor: EXECUTOR,
      payload: { ...payload, transfers: [{ amount: 1n, recipient: stranger }] },
    },
  ])("refuses $name", ({ executor, payload }) => {
    expect(() => assertRouteOnExecutor({ executor, payload }, MULTI_STEP)).toThrow(
      expect.objectContaining({ code: "move.routeMismatch" }),
    )
  })
})
