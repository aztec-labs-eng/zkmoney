import { BatchCall } from "@aztec-labs/aztec.js/contracts"
import { publishContractClass, publishInstance } from "@aztec-labs/aztec.js/deployment"
import type { L2AmountClaim } from "@aztec-labs/aztec.js/ethereum"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { isL1ToL2MessageReady } from "@aztec-labs/aztec.js/messaging"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { Account } from "@aztec-labs/aztec.js/account"
import { createLogger } from "@aztec-labs/foundation/log"
import { FeeJuiceContract } from "@aztec-labs/aztec.js/protocol"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  getContractInstanceFromInstantiationParams,
  type ContractInstanceWithAddress,
} from "@aztec-labs/stdlib/contract"
import { Gas, GasSettings } from "@aztec-labs/stdlib/gas"
import { siloNullifier } from "@aztec-labs/stdlib/hash"
import { computeFeeJuiceMessageNullifier } from "@aztec-labs/stdlib/messaging"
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

export interface BootstrapInventory {
  classPublished: boolean
  instancePublished: boolean
  initialised: boolean
  balance: bigint
}

export type BootstrapAction =
  | { kind: "ready" }
  | { kind: "build"; publishClass: boolean; publishInstance: boolean; initialise: boolean }
  | { kind: "empty" }

export function planBootstrap(inv: BootstrapInventory, _threshold: bigint): BootstrapAction {
  const whole = inv.classPublished && inv.instancePublished && inv.initialised
  if (!whole) {
    return {
      kind: "build",
      publishClass: !inv.classPublished,
      publishInstance: !inv.instancePublished,
      initialise: !inv.initialised,
    }
  }
  return inv.balance === 0n ? { kind: "empty" } : { kind: "ready" }
}

export interface BootstrapParams {
  salt: Fr
  password: string
  maxFee: bigint
  threshold: bigint
  bridgeAmount: bigint
  artifact: ContractArtifact
}

export interface BootstrapDeps {
  node: AztecNode
  wallet: ObsidionWalletBackend
  admin: Account
  store: BootstrapClaimStore
  chain: ChainIdentity
  bridge: (recipient: AztecAddress, amount: bigint) => Promise<L2AmountClaim>
  awaitMessageReady: (messageHash: Fr) => Promise<void>
}

export async function derivePasswordFpcInstance(
  params: BootstrapParams,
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
  created: boolean
}

export async function bootstrapPasswordFpc(
  deps: BootstrapDeps,
  params: BootstrapParams,
): Promise<BootstrapResult> {
  const adminAddress = deps.admin.getAddress()
  const instance = await derivePasswordFpcInstance(params, adminAddress)
  const address = instance.address.toString()
  log.info(`PasswordFPC counterfactual ${address}`)

  await deps.wallet.registerContract(instance, params.artifact)

  const pending = await reconcileRecords(deps, address)

  const inventory = await inventoryPasswordFpc(deps, instance, params)
  const action = planBootstrap(inventory, params.threshold)

  if (action.kind !== "build") {
    if (pending) {
      throw new Error(
        `PasswordFPC ${address} needs no deployment, but an unclaimed deposit of ` +
          `${pending.claimAmount} is still outstanding for it. Consume it (refuel) or clear the ` +
          `record before re-running — a whole instance proves some batch claimed some deposit, ` +
          `not this one.`,
      )
    }
    if (action.kind === "empty") {
      throw new Error(
        `PasswordFPC ${address} is live but its reserve is empty, and every step of this deploy ` +
          `pays through it. Top it up (refuel) before re-running.`,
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

function toPendingClaim(record: ClaimRecord): PendingClaim {
  return {
    claimAmount: BigInt(record.claimAmount),
    claimSecret: Fr.fromHexString(record.claimSecret),
    messageLeafIndex: BigInt(record.messageLeafIndex),
  }
}

async function reconcileRecords(
  deps: BootstrapDeps,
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

async function bridgeAndRecord(
  deps: BootstrapDeps,
  params: BootstrapParams,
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

async function feeJuiceBalance(
  wallet: ObsidionWalletBackend,
  owner: AztecAddress,
  from: AztecAddress,
): Promise<bigint> {
  const feeJuice = FeeJuiceContract.withWallet(wallet)
  const { result } = await feeJuice.methods.balance_of_public(owner).simulate({ from })
  return BigInt(result.toString())
}

interface PendingClaim {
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

export async function bootstrapGasSettings(node: AztecNode, headroom = 1): Promise<GasSettings> {
  const { txsLimits } = await node.getNodeInfo()
  const base = await getBlockBaseMaxFees(node)
  return GasSettings.fallback({
    maxFeesPerGas: headroom === 1 ? base : base.mul(headroom),
    gasLimits: Gas.from(txsLimits.gas),
  })
}

export async function bootstrapBatchCalls(
  deps: Pick<BootstrapDeps, "wallet" | "admin">,
  params: BootstrapParams,
  instance: ContractInstanceWithAddress,
  claim: PendingClaim,
  action: Extract<BootstrapAction, { kind: "build" }>,
): Promise<unknown[]> {
  const sender = deps.admin.getAddress()
  const passwordHash = await computeFpcPasswordHash(params.password)

  const feeJuice = FeeJuiceContract.withWallet(deps.wallet)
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

const FEE_QUOTE_HEADROOM = 4

export async function graphGasSettings(node: AztecNode): Promise<GasSettings> {
  return await bootstrapGasSettings(node, FEE_QUOTE_HEADROOM)
}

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

export { isL1ToL2MessageReady }
