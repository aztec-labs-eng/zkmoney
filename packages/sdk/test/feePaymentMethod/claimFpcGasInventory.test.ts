/**
 * The ClaimFPC gas inventory, from both ends it has to satisfy.
 *
 * Derivation canary: `deriveClaimFpcGasBudgets` carries its own cross-checks and throws on any of:
 * `CLAIM_FPC_OVERHEAD_GAS` disagreeing with the kernel's metering constants or the measured table; a
 * fixed-shape model (authorize_intents, account_setup, sipa broadcast, the publish_da chunking) not
 * reproducing its measured marginal to the gas; a worst-case spend budget failing to dominate its
 * measured shape. Fails when an aztec bump moves the metering constants, when Noir and TS drift
 * apart, or when the checked-in gas table goes stale — the fix is updating the model / re-measuring
 * (CLAIMFPC_GAS_REPORT=1, sdk fpc suites), never editing numbers. The ladder case pins the modeled
 * spend recursion against the vendored oxide token source so a bumped pin that moves the ladder
 * fails here.
 *
 * Declared-limits canary: what a sponsored send actually declares (`claimFpcSponsoredFee`) has to
 * cover every measured tx of its shape and still fit the ceiling the deploy priced from the same
 * numbers. Sandbox fees are ~200,000x below testnet's, so no sandbox suite can catch a declared
 * limit that overshoots a whitelist ceiling — that arithmetic is pinned here instead.
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { describe, expect, it } from "vitest"
import { claimFpcOverheadGas, claimFpcRefuelGas } from "@obsidion/contracts"
import {
  claimFpcBatchGas,
  claimFpcCallGas,
  claimFpcSponsoredFee,
} from "../../src/feePaymentMethod/claimFpcBatchGas.js"
import { claimFpcRefuelFee } from "../../src/feePaymentMethod/claimFpcRefuel.js"
import { deriveClaimFpcGasBudgets } from "../../src/feePaymentMethod/claimFpcGasBudgets.js"
import { SPEND_LADDER } from "../../src/feePaymentMethod/claimFpcGasModel.js"
import { CLAIM_FPC_GAS_TABLE } from "../../src/feePaymentMethod/claimFpcGasTable.js"
import { meterClaimFpcOverheadGas } from "../../src/feePaymentMethod/claimFpcOverhead.js"
import { flavorCalls } from "../utils/claimFpcShapes.js"

const OXIDE_TOKEN_MAIN = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../vendor/oxide/noir-projects/oxide_token_contract/src/main.nr",
)

/**
 * The fee-per-gas the deployed whitelist prices its ceilings at
 * (MAX_FEE_PER_{DA,L2}_GAS in packages/backend/src/claimFpcConfig.ts). A deploy that lowers it
 * without the declared-limits side following turns every sponsored tx into the assertion failure
 * these cases exist to prevent.
 */
const CONFIG_FEE_PER_GAS = 10n ** 13n
/** Testnet, 2026-08-06: worst predicted min fee 2.233e12 x the base wallet's 1.5 padding. */
const TESTNET_DECLARED_FEE_PER_L2_GAS = 3349589516130n

/** The calls a measured table key carries — the shared shape parser (email-claim aware). */
const callsOf = flavorCalls

/** What the circuit compares: declared limits priced at the tx's fee-per-gas. */
function maxPossibleFee(
  gas: { daGas: number; l2Gas: number },
  feePerDaGas: bigint,
  feePerL2Gas: bigint,
): bigint {
  return BigInt(gas.daGas) * feePerDaGas + BigInt(gas.l2Gas) * feePerL2Gas
}

describe("ClaimFPC gas derivation", () => {
  it("charges the overhead the metering constants derive", () => {
    expect(claimFpcOverheadGas()).toEqual(meterClaimFpcOverheadGas())
  })

  it("derives budgets with every model-vs-measured cross-check passing", () => {
    const budgets = deriveClaimFpcGasBudgets()
    for (const [name, gas] of Object.entries(budgets)) {
      expect(gas.daGas, `${name}.daGas`).toBeGreaterThanOrEqual(0)
      expect(gas.l2Gas, `${name}.l2Gas`).toBeGreaterThan(0)
    }
    // The base dominates every fixed marginal by construction (it carries the protocol's per-tx gas).
    expect(budgets.base.l2Gas).toBeGreaterThan(budgets.mAuth.l2Gas)
    // Worst-case spend budgets sit strictly above the fixed marginals.
    expect(budgets.mTransfer.l2Gas).toBeGreaterThan(budgets.mSetup.l2Gas)
  })

  it("accepts the compiled contract's overhead and rejects a drifted one", () => {
    expect(() => deriveClaimFpcGasBudgets(claimFpcOverheadGas())).not.toThrow()
    const drifted = { ...claimFpcOverheadGas(), l2Gas: claimFpcOverheadGas().l2Gas + 100 }
    expect(() => deriveClaimFpcGasBudgets(drifted)).toThrow(/overhead gas drift/)
  })

  it("mirrors the vendored oxide token's spend ladder", () => {
    const src = readFileSync(OXIDE_TOKEN_MAIN, "utf8")
    const noirGlobal = (name: string): number => {
      const match = new RegExp(`global ${name}: u32 = (\\d+);`).exec(src)
      if (!match) throw new Error(`global ${name} not found in ${OXIDE_TOKEN_MAIN}`)
      return Number(match[1])
    }
    expect(SPEND_LADDER.initialNotes).toBe(noirGlobal("INITIAL_TRANSFER_CALL_MAX_NOTES"))
    expect(SPEND_LADDER.recursiveNotes).toBe(noirGlobal("RECURSIVE_TRANSFER_CALL_MAX_NOTES"))
    expect(SPEND_LADDER.initialDeposits).toBe(noirGlobal("INITIAL_TRANSFER_CALL_MAX_DEPOSITS"))
    expect(SPEND_LADDER.recursiveDeposits).toBe(noirGlobal("RECURSIVE_TRANSFER_CALL_MAX_DEPOSITS"))
  })
})

describe("ClaimFPC declared gas limits", () => {
  it("prices every whitelisted call and refuses the rest", () => {
    const budgets = deriveClaimFpcGasBudgets()
    expect(claimFpcCallGas({ name: "entrypoint_setup_intents_only" })).toEqual(budgets.mSetup)
    expect(claimFpcCallGas({ name: "authorize_intents" })).toEqual(budgets.mAuth)
    expect(claimFpcCallGas({ name: "broadcast_sipa_with_proof" })).toEqual(budgets.mSipa)
    expect(claimFpcCallGas({ name: "transfer" })).toEqual(budgets.mTransfer)
    expect(claimFpcCallGas({ name: "withdraw" })).toEqual(budgets.mWithdraw)
    expect(claimFpcCallGas({ name: "deposit" })).toEqual(budgets.mPaylinkDeposit)
    expect(claimFpcCallGas({ name: "claim" })).toEqual(budgets.mPaylinkClaim)
    // The email claim shares the name; the zkJWT vkey+proof in its args is the discriminator.
    expect(claimFpcCallGas({ name: "claim", args: new Array(573) })).toEqual(
      budgets.mPaylinkEmailClaim,
    )
    expect(budgets.mPaylinkEmailClaim.l2Gas).toBeGreaterThan(budgets.mPaylinkClaim.l2Gas)
    // The DA leg rides its operation's budget, so it adds nothing of its own.
    expect(claimFpcCallGas({ name: "publish_da" })).toEqual({ daGas: 0, l2Gas: 0 })
    expect(() => claimFpcCallGas({ name: "mint_to_private" })).toThrow(/cannot sponsor/)
  })

  it("charges the entrypoint overhead once per batch", () => {
    const { base, mAuth, mSipa } = deriveClaimFpcGasBudgets()
    expect(claimFpcBatchGas([])).toEqual(base)
    expect(
      claimFpcBatchGas([{ name: "authorize_intents" }, { name: "broadcast_sipa_with_proof" }]),
    ).toEqual({
      daGas: base.daGas + mAuth.daGas + mSipa.daGas,
      l2Gas: base.l2Gas + mAuth.l2Gas + mSipa.l2Gas,
    })
  })

  it("pins refuel's declared limits to the artifact global and the measured table", () => {
    // refuel is the FPC's own entrypoint tx (fixed shape), so declared == artifact == measured
    // exactly; claimFpcRefuelFee throws on table drift, and the sandbox e2e pins the live send.
    const measured = CLAIM_FPC_GAS_TABLE["refuel"]!
    expect(claimFpcRefuelGas()).toEqual({ daGas: measured.daGas, l2Gas: measured.l2Gas })
    const { gasSettings } = claimFpcRefuelFee()
    expect(gasSettings.teardownGasLimits.l2Gas).toBe(0)
    expect({ daGas: gasSettings.gasLimits.daGas, l2Gas: gasSettings.gasLimits.l2Gas }).toEqual(
      claimFpcRefuelGas(),
    )
  })

  it("declares limits that cover every measured sponsored batch and fit its ceiling", () => {
    // Bracketed keys are sponsored-batch shapes; `refuel` (its own entrypoint) is pinned above.
    const batchFlavors = Object.entries(CLAIM_FPC_GAS_TABLE).filter(([key]) => key.includes("["))
    expect(batchFlavors.length).toBe(Object.keys(CLAIM_FPC_GAS_TABLE).length - 1)
    for (const [tableKey, measured] of batchFlavors) {
      const calls = callsOf(tableKey)
      const { gasSettings } = claimFpcSponsoredFee(calls)
      // The assert sums both limits, and no sponsorable call registers a public teardown function.
      expect(gasSettings.teardownGasLimits.l2Gas, tableKey).toBe(0)
      const declared = {
        daGas: gasSettings.gasLimits.daGas + gasSettings.teardownGasLimits.daGas,
        l2Gas: gasSettings.gasLimits.l2Gas + gasSettings.teardownGasLimits.l2Gas,
      }

      // Execution: the tx must fit inside what it declared.
      expect(declared.daGas, `${tableKey} daGas`).toBeGreaterThanOrEqual(measured.daGas)
      expect(declared.l2Gas, `${tableKey} l2Gas`).toBeGreaterThanOrEqual(measured.l2Gas)

      // Sponsorship: the batch's ceiling is these same numbers at the config's price, so the assert
      // holds exactly while the tx declares no more per gas than the FPC sponsors at.
      const ceiling = maxPossibleFee(declared, CONFIG_FEE_PER_GAS, CONFIG_FEE_PER_GAS)
      expect(
        maxPossibleFee(declared, 0n, TESTNET_DECLARED_FEE_PER_L2_GAS),
        `${tableKey} at testnet fees`,
      ).toBeLessThanOrEqual(ceiling)
      expect(
        maxPossibleFee(declared, CONFIG_FEE_PER_GAS, CONFIG_FEE_PER_GAS),
        `${tableKey} at the sponsored price`,
      ).toBeLessThanOrEqual(ceiling)
    }
  })

  it("fits ceilings that the estimation-pass defaults blow past", () => {
    // Why the helper exists: left to default, the gas-estimation simulation declares three times
    // MAX_PROCESSABLE_L2_GAS (GasSettings.forEstimation) and a real send the network's per-tx
    // admission limit — both an order of magnitude above any sponsored batch, so the fee assert
    // rejects txs the FPC would have paid for. Numbers are testnet's (txsLimits.gas l2 6_540_000).
    const declared = claimFpcSponsoredFee([
      { name: "entrypoint_setup_intents_only" },
      { name: "broadcast_sipa_with_proof" },
    ]).gasSettings.gasLimits
    const ceiling = maxPossibleFee(declared, CONFIG_FEE_PER_GAS, CONFIG_FEE_PER_GAS)
    const atTestnetFees = (l2Gas: number) =>
      maxPossibleFee({ daGas: 0, l2Gas }, 0n, TESTNET_DECLARED_FEE_PER_L2_GAS)

    expect(atTestnetFees(declared.l2Gas)).toBeLessThanOrEqual(ceiling)
    expect(atTestnetFees(3 * 6_540_000)).toBeGreaterThan(ceiling)
    expect(atTestnetFees(6_540_000 + 6_540_000 / 8)).toBeGreaterThan(ceiling)
  })
})
