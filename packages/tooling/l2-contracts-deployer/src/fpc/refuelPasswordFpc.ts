/**
 * Top up a live PasswordFPC through its own `refuel` entrypoint: bridge fee juice to the FPC's
 * address and have the FPC claim it, paying for the claim out of the claimed amount. Nothing else
 * can pay when the reserve is dry, and the admin never holds fee juice.
 *
 * The bridge records through the bootstrap's claim store, so a crash between the L1 deposit and
 * the L2 claim resumes here on the next run, and a claim a bootstrap left unconsumed is consumed
 * here as well.
 */
import { NO_FROM } from "@aztec/aztec.js/account"
import { Contract } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import type { AztecNode } from "@aztec/aztec.js/node"
import { createLogger } from "@aztec/foundation/log"
import { Gas, GasFees, GasSettings } from "@aztec/stdlib/gas"
import type { ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { getBlockBaseMaxFees } from "@obsidion/sdk"
import { assertWithinFpcMaxFee } from "./bootstrapPasswordFpcForDeploy.js"
import { planRefuel, refuelFeeCap, type RefuelAction } from "./refuelPlan.js"
import {
  bridgeAndRecord,
  derivePasswordFpcInstance,
  feeJuiceBalance,
  reconcileRecords,
  toPendingClaim,
  type BootstrapDeps,
  type BootstrapParams,
  type PendingClaim,
} from "./bootstrapPasswordFpc.js"

export { planRefuel, refuelFeeCap, REFUEL_MAX_FEE, type RefuelAction } from "./refuelPlan.js"

const log = createLogger("backend:passwordfpc-refuel")

// A budget, not a measurement: one private call plus the FeeJuice public claim. Declared because
// the contract checks the declared worst case against `refuelFeeCap` in private, which the
// wallet's estimation defaults (the node's per-tx limits) would fail.
const REFUEL_GAS_LIMITS = new Gas(4_000, 1_500_000)
const REFUEL_FEE_HEADROOM = 2

export interface RefuelResult {
  instance: ContractInstanceWithAddress
  action: RefuelAction
  balanceAfter: bigint
}

/** Gas a refuel declares, priced at the current base fees with headroom. */
export async function refuelGasSettings(node: AztecNode): Promise<GasSettings> {
  const base = await getBlockBaseMaxFees(node)
  return GasSettings.from({
    gasLimits: REFUEL_GAS_LIMITS,
    teardownGasLimits: Gas.empty(),
    maxFeesPerGas: base.mul(REFUEL_FEE_HEADROOM),
    maxPriorityFeesPerGas: new GasFees(0, 0),
  })
}

export async function refuelPasswordFpc(
  deps: BootstrapDeps,
  params: BootstrapParams,
): Promise<RefuelResult> {
  const adminAddress = deps.admin.getAddress()
  const instance = await derivePasswordFpcInstance(params, adminAddress)
  const address = instance.address.toString()

  if (!(await deps.node.getContract(instance.address))) {
    throw new Error(
      `no PasswordFPC at ${address} for this slot — the deploy bootstraps it; a refuel only tops ` +
        `up a live one`,
    )
  }
  await deps.wallet.registerContract(instance, params.artifact)

  const pending = await reconcileRecords(deps, address)
  const balance = await feeJuiceBalance(deps.wallet, instance.address, adminAddress)
  const action = planRefuel(balance, params.threshold, pending !== undefined)
  if (action.kind === "skip") {
    log.info(
      `PasswordFPC ${address} holds ${balance} fee juice (threshold ${params.threshold}) — nothing to do`,
    )
    return { instance, action, balanceAfter: balance }
  }

  const claim = pending ?? (await bridgeAndRecord(deps, params, instance.address, address))
  log.info(
    `${action.resume ? "resuming" : "bridged"} a claim of ${claim.claimAmount} for PasswordFPC ${address}`,
  )
  await deps.awaitMessageReady(Fr.fromHexString(claim.messageHash))
  await sendRefuel(deps, params, instance, toPendingClaim(claim))
  await deps.store.clear(address)

  const balanceAfter = await feeJuiceBalance(deps.wallet, instance.address, adminAddress)
  log.info(`PasswordFPC ${address} refueled: ${balance} → ${balanceAfter}`)
  return { instance, action, balanceAfter }
}

/**
 * The FPC names itself fee payer inside `refuel`, so the payload carries no payment method and is
 * sent from nobody: a NO_FROM entrypoint payload must stay a single call.
 */
async function sendRefuel(
  deps: Pick<BootstrapDeps, "node" | "wallet">,
  params: BootstrapParams,
  instance: ContractInstanceWithAddress,
  claim: PendingClaim,
): Promise<void> {
  const gasSettings = await refuelGasSettings(deps.node)
  assertWithinFpcMaxFee(gasSettings, refuelFeeCap(claim.claimAmount))

  const fpc = Contract.at(instance.address, params.artifact, deps.wallet)
  const requested = await fpc.methods.refuel!(
    claim.claimAmount,
    claim.claimSecret,
    claim.messageLeafIndex,
  ).request()
  const payload = new ExecutionPayload(
    requested.calls,
    requested.authWitnesses,
    requested.capsules,
    requested.extraHashedArgs,
    instance.address,
  )
  await deps.wallet.sendTx(payload, {
    from: NO_FROM,
    fee: {
      gasSettings: {
        gasLimits: gasSettings.gasLimits,
        teardownGasLimits: gasSettings.teardownGasLimits,
        maxFeesPerGas: gasSettings.maxFeesPerGas,
      },
    },
    wait: { timeout: 600 },
  } as never)
}
