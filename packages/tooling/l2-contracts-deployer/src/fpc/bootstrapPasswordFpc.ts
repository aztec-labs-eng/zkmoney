/**
 * Self-funded PasswordFPC bootstrap — the step that runs before `runDeployment`.
 *
 * The deploy admin is a governance key and must never hold fee juice, so the FPC that pays for the
 * deploy cannot be paid for by the admin. Instead fee juice is bridged to the FPC's counterfactual
 * address and the deploying transaction claims it and spends from it, with the FPC naming itself
 * fee payer from inside its own constructor.
 *
 * The bridge is the framework's own: `L1FeeJuicePortalManager` generates the claim secret and
 * returns it after the deposit mines, so the window between broadcasting the deposit and recording
 * its claim is unprotected — a crash there strands `bridgeAmount`. A marker written before the send
 * makes a retry on the same state refuse rather than bridge again; it holds no secret, so the
 * deposit behind it is not recoverable from the record.
 *
 * Every record carries the chain incarnation it was made against and is reconciled against the
 * fee-juice message nullifier on each run: spent records are dropped, a live one for another
 * address or for an instance that is already whole refuses the run by name.
 *
 * Creation and crash-resume only. Refilling a live FPC is the fund run's job (refuelPasswordFpc.ts):
 * nobody runs a deploy in order to top up an FPC, and folding it in would make every deploy carry a
 * bridge it almost never needs.
 */
import { BatchCall } from "@aztec/aztec.js/contracts"
import { publishContractClass, publishInstance } from "@aztec/aztec.js/deployment"
import { L1FeeJuicePortalManager, type L2AmountClaim } from "@aztec/aztec.js/ethereum"
import { Fr } from "@aztec/aztec.js/fields"
import { isL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import type { AztecNode } from "@aztec/aztec.js/node"
import { ProtocolContractAddress } from "@aztec/aztec.js/protocol"
import type { Account } from "@aztec/aztec.js/account"
import { createLogger } from "@aztec/foundation/log"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  getContractInstanceFromInstantiationParams,
  type ContractInstanceWithAddress,
} from "@aztec/stdlib/contract"
import { Gas, GasSettings } from "@aztec/stdlib/gas"
import { siloNullifier } from "@aztec/stdlib/hash"
import { computeFeeJuiceMessageNullifier } from "@aztec/stdlib/messaging"
import {
  computeFpcPasswordHash,
  getBlockBaseMaxFees,
  PasswordFPCBootstrapPaymentMethod,
  PasswordFPCPaymentMethod,
} from "@obsidion/sdk"
import type { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import {
  isClaimRecord,
  type BootstrapClaimStore,
  type ChainIdentity,
  type ClaimRecord,
} from "./bootstrapClaimStore.js"

const log = createLogger("backend:passwordfpc-bootstrap")

/** What the on-chain instance is missing. Each part is published or run separately. */
export interface BootstrapInventory {
  classPublished: boolean
  instancePublished: boolean
  /** The FPC's own storage carries the expected password hash, so its initializer ran with our args. */
  initialised: boolean
  balance: bigint
}

export type BootstrapAction =
  | { kind: "ready" }
  | { kind: "build"; publishClass: boolean; publishInstance: boolean; initialise: boolean }
  | { kind: "empty" }

/**
 * Which transaction this run owes, given what is on chain. Phase-ordered, not a predicate list:
 * an instance that is not yet whole is completed before its balance is allowed to decide anything,
 * because the transaction that completes it is also the one that funds it.
 *
 * Topping a live FPC up is deliberately NOT here (see refuelPasswordFpc.ts). Nobody runs a deploy
 * in order to refill an FPC, and folding it in would make every deploy carry a bridge it almost
 * never needs. A live reserve that has run dry is reported, not repaired.
 */
export function planBootstrap(inv: BootstrapInventory, threshold: bigint): BootstrapAction {
  const whole = inv.classPublished && inv.instancePublished && inv.initialised
  if (!whole) {
    return {
      kind: "build",
      publishClass: !inv.classPublished,
      publishInstance: !inv.instancePublished,
      initialise: !inv.initialised,
    }
  }
  // Zero is the only balance a deploy cannot proceed from, since every step pays through this FPC.
  // Anything above it still pays, and `threshold` only decides whether to warn.
  return inv.balance === 0n ? { kind: "empty" } : { kind: "ready" }
}

export interface BootstrapParams {
  /** Registry slot salt — the same one the deploy graph uses, so the FPC rotates per slot. */
  salt: Fr
  password: string
  maxFee: bigint
  /** Reserve floor. The bootstrap's own fee is deducted before anything reads the reserve. */
  threshold: bigint
  /** Bridged per top-up. Size it so `amount - bootstrapFee` still clears `threshold`. */
  bridgeAmount: bigint
  artifact: ContractArtifact
}

export interface BootstrapDeps {
  node: AztecNode
  wallet: ObsidionWalletBackend
  admin: Account
  store: BootstrapClaimStore
  /** The chain incarnation records are bound to; a mismatch refuses the run. */
  chain: ChainIdentity
  /** Bridge fee juice to `recipient`; returns once the L1 deposit has mined. */
  bridge: (recipient: AztecAddress, amount: bigint) => Promise<L2AmountClaim>
  /**
   * Block until an L1→L2 message is consumable. Tx-driven chains need blocks driven; wall-clock
   * chains only need polling — the caller knows which it is.
   */
  awaitMessageReady: (messageHash: Fr) => Promise<void>
}

/** Derive the counterfactual. Universal deploy: the address must not depend on who sends. */
export async function derivePasswordFpcInstance(
  params: Pick<BootstrapParams, "salt" | "password" | "maxFee" | "artifact">,
  admin: AztecAddress,
): Promise<ContractInstanceWithAddress> {
  const passwordHash = await computeFpcPasswordHash(params.password)
  return await getContractInstanceFromInstantiationParams(params.artifact, {
    salt: params.salt,
    constructorArtifact: "constructor_and_pay",
    constructorArgs: [admin, passwordHash, params.maxFee],
  })
}

export interface BootstrapResult {
  instance: ContractInstanceWithAddress
  artifact: ContractArtifact
  /** True when this run published or initialised the instance, as opposed to finding it whole. */
  created: boolean
}

/**
 * Bring a PasswordFPC into existence without the admin holding any fee juice.
 *
 * Creation only. A live FPC is used as-is; refilling one is the fund run's job, not something a
 * deploy should carry.
 */
export async function bootstrapPasswordFpc(
  deps: BootstrapDeps,
  params: BootstrapParams,
): Promise<BootstrapResult> {
  const adminAddress = deps.admin.getAddress()
  const instance = await derivePasswordFpcInstance(params, adminAddress)
  const address = instance.address.toString()
  log.info(`PasswordFPC counterfactual ${address}`)

  // The FPC must be known to this PXE before anything simulates against it.
  await deps.wallet.registerContract(instance, params.artifact)

  // Reconcile every record before the inventory decides anything: a spent one is noise, a live one
  // for another address is real money, and a marker means a deposit may exist whose secret is gone.
  const pending = await reconcileRecords(deps, address)

  const inventory = await inventoryPasswordFpc(deps, instance, params)
  const action = planBootstrap(inventory, params.threshold)

  if (action.kind !== "build") {
    if (pending) {
      throw new Error(
        `PasswordFPC ${address} needs no deployment, but an unclaimed deposit of ` +
          `${pending.claimAmount} is still outstanding for it. Consume it (the fund run) or clear the ` +
          `record before re-running — a whole instance proves some batch claimed some deposit, ` +
          `not this one.`,
      )
    }
    if (action.kind === "empty") {
      throw new Error(
        `PasswordFPC ${address} is live but its reserve is empty, and every step of this deploy ` +
          `pays through it. Top it up (the fund run) before re-running.`,
      )
    }
    if (inventory.balance < params.threshold) {
      log.warn(
        `PasswordFPC reserve ${inventory.balance} is below the ${params.threshold} threshold — ` +
          `this deploy will proceed, but top it up before it runs dry.`,
      )
    }
    log.info(`PasswordFPC is whole with ${inventory.balance} fee juice — nothing to do`)
    return { instance, artifact: params.artifact, created: false }
  }

  // An incomplete instance holding fee juice means a batch consumed its claim and then reverted.
  // Bridging again would double-fund it; completing it without a claim is the operator tool's job.
  if (inventory.balance > 0n && !pending) {
    throw new Error(
      `PasswordFPC ${address} is incomplete but already holds ${inventory.balance} fee juice — a ` +
        `previous bootstrap consumed its claim and then failed. Bridging again would double-fund ` +
        `it; completing it needs an operator tool that runs the constructor and publications from ` +
        `the existing balance. A fresh registry slot is the workaround.`,
    )
  }

  const claim = pending ?? (await bridgeAndRecord(deps, params, instance.address, address))
  await deps.awaitMessageReady(Fr.fromHexString(claim.messageHash))

  await sendBootstrapBatch(deps, params, instance, toPendingClaim(claim), action)
  await deps.store.clear(address)
  return { instance, artifact: params.artifact, created: true }
}

export function toPendingClaim(record: ClaimRecord): PendingClaim {
  return {
    claimAmount: BigInt(record.claimAmount),
    claimSecret: Fr.fromHexString(record.claimSecret),
    messageLeafIndex: BigInt(record.messageLeafIndex),
  }
}

/**
 * Drop records the chain shows as spent; refuse on anything still live that this run cannot
 * consume. Returns our own live claim, if there is one.
 */
export async function reconcileRecords(
  deps: Pick<BootstrapDeps, "node" | "store" | "chain">,
  address: string,
): Promise<ClaimRecord | undefined> {
  let ours: ClaimRecord | undefined
  for (const { address: recorded, record } of await deps.store.all()) {
    if (!sameChain(record.chain, deps.chain)) {
      throw new Error(
        `the claim store holds a record for ${recorded} made against another chain ` +
          `(rollup ${record.chain.rollupAddress}, portal ${record.chain.portal}, L1 chain ` +
          `${record.chain.l1ChainId}); this run targets rollup ${deps.chain.rollupAddress}, ` +
          `portal ${deps.chain.portal}, L1 chain ${deps.chain.l1ChainId}. Reconnect to the ` +
          `recorded deployment and consume it there, or clear the record once that deployment is ` +
          `written off.`,
      )
    }
    if (!isClaimRecord(record)) {
      throw new Error(
        `a bridge for ${recorded} started at ${record.startedAt} and never recorded its claim. ` +
          `The deposit may exist, and the marker holds no secret to consume it with: check the L1 ` +
          `funder's history, then clear the record — writing the deposit off if it was broadcast.`,
      )
    }
    if (
      await isClaimConsumed(
        deps.node,
        Fr.fromHexString(record.messageHash),
        Fr.fromHexString(record.claimSecret),
      )
    ) {
      log.info(`claim for ${recorded} was already consumed on chain — dropping the record`)
      await deps.store.clear(recorded)
      continue
    }
    if (recorded !== address) {
      throw new Error(
        `the claim store holds an unconsumed deposit of ${record.claimAmount} for ${recorded}, a ` +
          `PasswordFPC this run will never deploy. Something address-affecting changed (password, ` +
          `class id, max fee, admin or slot). Consume or write it off before bridging again — the ` +
          `deploy will not abandon it silently.`,
      )
    }
    ours = record
  }
  return ours
}

function sameChain(a: ChainIdentity, b: ChainIdentity): boolean {
  return (
    a.l1ChainId === b.l1ChainId &&
    a.l1GenesisHash.toLowerCase() === b.l1GenesisHash.toLowerCase() &&
    a.rollupAddress.toLowerCase() === b.rollupAddress.toLowerCase() &&
    a.portal.toLowerCase() === b.portal.toLowerCase()
  )
}

/**
 * Bridge, recording a marker first. The portal manager mints the secret internally and returns it
 * only after the deposit mines, so the marker is all that stands between a crash in that window and
 * a retry bridging a second time.
 */
export async function bridgeAndRecord(
  deps: Pick<BootstrapDeps, "store" | "chain" | "bridge">,
  params: Pick<BootstrapParams, "bridgeAmount">,
  recipient: AztecAddress,
  address: string,
): Promise<ClaimRecord> {
  await deps.store.stage(address, { chain: deps.chain, startedAt: new Date().toISOString() })
  const claim = await deps.bridge(recipient, params.bridgeAmount)
  const record: ClaimRecord = {
    chain: deps.chain,
    claimAmount: claim.claimAmount.toString(),
    claimSecret: claim.claimSecret.toString(),
    messageLeafIndex: claim.messageLeafIndex.toString(),
    messageHash: claim.messageHash,
  }
  await deps.store.stage(address, record)
  return record
}

async function inventoryPasswordFpc(
  deps: BootstrapDeps,
  instance: ContractInstanceWithAddress,
  params: BootstrapParams,
): Promise<BootstrapInventory> {
  const onChain = await deps.node.getContract(instance.address)
  const classMeta = await deps.wallet.getContractClassMetadata(instance.currentContractClassId)

  // Initialisation is read off the FPC's own storage rather than the protocol nullifier: the
  // password slot proves not only that the initializer ran, but that it ran with our arguments.
  const passwordSlot = params.artifact.storageLayout?.["password"]?.slot
  let initialised = false
  if (onChain && passwordSlot) {
    const stored = await deps.node.getPublicStorageAt("latest", instance.address, passwordSlot)
    const expected = await computeFpcPasswordHash(params.password)
    initialised = stored.equals(expected)
  }

  const balance = await feeJuiceBalance(deps.wallet, instance.address, deps.admin.getAddress())
  return {
    classPublished: classMeta.isContractClassPubliclyRegistered,
    instancePublished: Boolean(onChain),
    initialised,
    balance,
  }
}

export async function feeJuiceBalance(
  wallet: ObsidionWalletBackend,
  owner: AztecAddress,
  from: AztecAddress,
): Promise<bigint> {
  const feeJuice = await FeeJuiceContract.at(
    AztecAddress.fromStringUnsafe(ProtocolContractAddress.FeeJuice.toString()),
    wallet,
  )
  const { result } = await feeJuice.methods.balance_of_public(owner).simulate({ from })
  return BigInt(result.toString())
}

/** The shape `sendBootstrapBatch` and a refuel spend. */
export interface PendingClaim {
  claimAmount: bigint
  claimSecret: Fr
  messageLeafIndex: bigint
}

async function isClaimConsumed(node: AztecNode, messageHash: Fr, secret: Fr): Promise<boolean> {
  const { feeJuice } = await node.getProtocolContractAddresses()
  const nullifier = await siloNullifier(
    feeJuice,
    await computeFeeJuiceMessageNullifier(messageHash, secret),
  )
  return (await node.getNullifierMembershipWitness("latest", nullifier)) !== undefined
}

/** `headroom` multiplies the fee-per-gas cap; a quote reused across a long run needs some. */
export async function bootstrapGasSettings(node: AztecNode, headroom = 1): Promise<GasSettings> {
  const { txsLimits } = await node.getNodeInfo()
  const base = await getBlockBaseMaxFees(node)
  return GasSettings.fallback({
    maxFeesPerGas: headroom === 1 ? base : base.mul(headroom),
    gasLimits: Gas.from(txsLimits.gas),
  })
}

/**
 * The calls that bring the FPC into existence and pay for themselves.
 *
 * Order is load-bearing. Sequencers admit only allow-listed public calls while setup is open, and
 * the fee-juice claim is on that list while ordinary publications are not — so the claim goes
 * first, and the publications must land after `constructor_and_pay` closes setup, which is why
 * they are deferred out of the deploy request rather than left inside it.
 *
 * Exported so a test can append a call and submit the payload itself.
 */
export async function bootstrapBatchCalls(
  deps: Pick<BootstrapDeps, "wallet" | "admin">,
  params: BootstrapParams,
  instance: ContractInstanceWithAddress,
  claim: PendingClaim,
  action: Extract<BootstrapAction, { kind: "build" }>,
): Promise<unknown[]> {
  const sender = deps.admin.getAddress()
  const passwordHash = await computeFpcPasswordHash(params.password)

  const feeJuice = await FeeJuiceContract.at(
    AztecAddress.fromStringUnsafe(ProtocolContractAddress.FeeJuice.toString()),
    deps.wallet,
  )
  const calls: unknown[] = [
    feeJuice.methods.claim(
      instance.address,
      claim.claimAmount,
      claim.claimSecret,
      claim.messageLeafIndex,
    ),
  ]

  if (action.initialise) {
    const { PasswordFPCContract } = await import("@obsidion/sdk")
    const deployMethod = PasswordFPCContract.deployWithOpts(
      {
        method: "constructor_and_pay",
        wallet: deps.wallet,
        artifact: params.artifact,
        instantiation: { salt: params.salt, universalDeploy: true },
      } as never,
      sender,
      passwordHash,
      params.maxFee,
    )
    calls.push(
      await deployMethod.request({
        fee: undefined,
        skipClassPublication: true,
        skipInstancePublication: true,
      } as never),
    )
  }
  if (action.publishClass) {
    calls.push(await publishContractClass(deps.wallet, params.artifact))
  }
  if (action.publishInstance) {
    calls.push(publishInstance(deps.wallet, instance))
  }
  return calls
}

async function sendBootstrapBatch(
  deps: BootstrapDeps,
  params: BootstrapParams,
  instance: ContractInstanceWithAddress,
  claim: PendingClaim,
  action: Extract<BootstrapAction, { kind: "build" }>,
): Promise<void> {
  const sender = deps.admin.getAddress()
  const gasSettings = await bootstrapGasSettings(deps.node)
  const calls = await bootstrapBatchCalls(deps, params, instance, claim, action)

  log.info(`sending bootstrap batch (${calls.length} calls) from ${sender.toString()}`)
  await new BatchCall(deps.wallet, calls as never).send({
    from: sender,
    fee: {
      paymentMethod: new PasswordFPCBootstrapPaymentMethod(instance.address, gasSettings),
      gasSettings,
    },
  } as never)
}

/**
 * Headroom on the one fee quote the whole run reuses. The framework quotes once and every layer
 * pays at that cap, so a base-fee rise mid-run would leave later transactions underpriced and
 * dropped. The sponsored branch takes 10x for the same reason; this stays lower because an FPC
 * call's declared fee is also checked against the contract's immutable `max_fee`, and 4x keeps a
 * worst-case declaration comfortably inside it.
 */
const FEE_QUOTE_HEADROOM = 4

/** The gas settings every deploy transaction declares — quoted once, reused for the whole run. */
export async function graphGasSettings(node: AztecNode): Promise<GasSettings> {
  return await bootstrapGasSettings(node, FEE_QUOTE_HEADROOM)
}

/** Build the payment method every deploy transaction pays through, once the FPC is live. */
export async function passwordFpcFeePolicy(
  node: AztecNode,
  result: BootstrapResult,
  password: string,
): Promise<{
  kind: "payment-method"
  paymentMethod: PasswordFPCPaymentMethod
  instance: ContractInstanceWithAddress
  artifact: ContractArtifact
}> {
  const gasSettings = await graphGasSettings(node)
  return {
    kind: "payment-method",
    paymentMethod: new PasswordFPCPaymentMethod(password, result.instance.address, gasSettings),
    instance: result.instance,
    artifact: result.artifact,
  }
}

// `isL1ToL2MessageReady` is re-exported so callers building an `awaitMessageReady` for a
// wall-clock chain do not need a second aztec.js import path.
export { isL1ToL2MessageReady }
