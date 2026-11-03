import { decodeMultiStepPayload } from "@oxide/l1-contracts/multi_step/index.js"
import { describe, expect, it } from "vitest"
import { cashOutDeployment } from "../../../src/core/services/peerCash/cashOutDeployment"
import { deriveCashOutAccount } from "../../../src/core/services/peerCash/cashOutKeys"
import {
  buildCashOutRoute,
  CASH_OUT_GAS_DAI,
} from "../../../src/core/services/peerCash/cashOutRoute"
import { planCashOut } from "../../../src/core/services/peerCash/planCashOut"
import { addr, CONTRACTS, DEPLOYMENT, multiStepDeployment } from "./fixtures"
import { WalletError } from "../../../src/engine/errors"

const DAI = 10n ** 18n
const commitment = `0x${"2".padStart(64, "0")}` as const

describe("cashOutDeployment", () => {
  it("binds the multi-step feature to the DAI bridge", () => {
    expect(cashOutDeployment(multiStepDeployment())).toEqual(DEPLOYMENT)
  })

  it("is absent without the feature, a bridge in its role, or any contract it needs", () => {
    expect(cashOutDeployment({ ...multiStepDeployment(), features: [] })).toBeUndefined()
    expect(cashOutDeployment(multiStepDeployment({ bridges: { dai: "nope" } }))).toBeUndefined()
    expect(
      cashOutDeployment(multiStepDeployment({ contracts: { cctpAdapter: addr("00") } })),
    ).toBeUndefined()
    expect(
      cashOutDeployment(multiStepDeployment({ variables: { baseLifiOutputOracle: "0x12" } })),
    ).toBeUndefined()
  })
})

describe("deriveCashOutAccount", () => {
  const secret = { toString: () => `0x${"7".repeat(64)}` }

  it("gives each index its own account, the same one every time", () => {
    const first = deriveCashOutAccount(secret, 0).address
    expect(deriveCashOutAccount(secret, 0).address).toBe(first)
    expect(deriveCashOutAccount(secret, 1).address).not.toBe(first)
    expect(deriveCashOutAccount({ toString: () => `0x${"8".repeat(64)}` }, 0).address).not.toBe(
      first,
    )
  })

  it("refuses a bad index or a secret that is not hex", () => {
    expect(() => deriveCashOutAccount(secret, -1)).toThrow(WalletError)
    expect(() => deriveCashOutAccount({ toString: () => "12" }, 0)).toThrow(WalletError)
  })
})

describe("buildCashOutRoute", () => {
  const recipient = addr("c1")
  const build = (arriving: bigint) =>
    buildCashOutRoute({
      deployment: DEPLOYMENT,
      arriving,
      relayerTip: DAI / 10n,
      recipient,
      recoveryCommitment: commitment,
      lifiNonce: 9n,
    })

  it("sends one DAI to the LI.FI lane and the rest through the PSM and CCTP", () => {
    const { userPayload, minUsdc } = build(101n * DAI)
    const payload = decodeMultiStepPayload(userPayload)
    expect(payload.relayerTip).toBe(DAI / 10n)
    expect(payload.recoveryCommitment).toBe(commitment)
    expect(payload.transfers.map((t) => [t.amount, t.recipient.toLowerCase()])).toEqual([
      [CASH_OUT_GAS_DAI, CONTRACTS.lifiIntentAdapter.toLowerCase()],
    ])
    expect(payload.remainderRecipient.toLowerCase()).toBe(CONTRACTS.makerPsmAdapter.toLowerCase())
    expect(payload.steps.map((s) => s.target.toLowerCase())).toEqual(
      [CONTRACTS.lifiIntentAdapter, CONTRACTS.makerPsmAdapter, CONTRACTS.cctpAdapter].map((a) =>
        a.toLowerCase(),
      ),
    )
    // 101 DAI less the 0.1 tip and the one for gas is 99.9; the PSM floor keeps 99.9%.
    expect(minUsdc).toBe((99_900_000n * 999n) / 1000n)
  })

  it("refuses an amount its gas and tip would eat", () => {
    expect(() => build(DAI)).toThrow(WalletError)
  })
})

describe("planCashOut", () => {
  const input = {
    deployment: DEPLOYMENT,
    masterSecret: { toString: () => `0x${"7".repeat(64)}` },
    index: 3,
    recoveryAccount: addr("e1"),
    amount: 101n * DAI,
    proverTip: DAI,
    relayerTip: DAI / 10n,
    nonce: `0x${"5".repeat(64)}` as const,
  }

  it("pays the index's account, net of the prover tip, under a commitment to the user's account", () => {
    const plan = planCashOut(input)
    expect(plan.account.address).toBe(deriveCashOutAccount(input.masterSecret, 3).address)
    expect(plan.minUsdc).toBe((98_900_000n * 999n) / 1000n)
    const { recoveryCommitment } = decodeMultiStepPayload(plan.userPayload)
    expect(planCashOut(input).userPayload.equals(plan.userPayload)).toBe(true)
    const other = planCashOut({ ...input, recoveryAccount: addr("e2") })
    expect(decodeMultiStepPayload(other.userPayload).recoveryCommitment).not.toBe(
      recoveryCommitment,
    )
  })
})
