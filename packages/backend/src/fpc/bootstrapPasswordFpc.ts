/**
 * Self-funded PasswordFPC bootstrap — the step that runs before `runDeployment`.
 *
 * The deploy admin is a governance key and must never hold fee juice, so the FPC that pays for the
 * deploy cannot be paid for by the admin. Instead fee juice is bridged to the FPC's counterfactual
 * address and the deploying transaction claims it and spends from it, with the FPC naming itself
 * fee payer from inside its own constructor.
 *
 * One entry point covers create, resume and top-up, in phases. The states overlap — a live,
 * uninitialised, low-balance instance matches "top up" and "initialise" at once — so they are
 * resolved in order rather than as a flat list of predicates.
 */
import { BatchCall } from "@aztec/aztec.js/contracts"
import { publishContractClass, publishInstance } from "@aztec/aztec.js/deployment"
import { generateClaimSecret } from "@aztec/aztec.js/ethereum"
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
import { computeSecretHash, siloNullifier } from "@aztec/stdlib/hash"
import { computeFeeJuiceMessageNullifier } from "@aztec/stdlib/messaging"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { FeeJuicePortalAbi } from "@aztec/l1-artifacts/FeeJuicePortalAbi"
import { encodeFunctionData, getContract, parseAbiItem, parseEventLogs, type Hex } from "viem"
import type { ExtendedViemWalletClient } from "@aztec/ethereum/types"
import {
  computeFpcPasswordHash,
  getBlockBaseMaxFees,
  PasswordFPCBootstrapPaymentMethod,
  PasswordFPCPaymentMethod,
} from "@obsidion/sdk"
import type { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import type { BootstrapClaimStore } from "./bootstrapClaimStore.js"

const log = createLogger("backend:passwordfpc-bootstrap")

const DEPOSIT_TO_AZTEC_PUBLIC = parseAbiItem(
  "event DepositToAztecPublic(bytes32 indexed to, uint256 amount, bytes32 secretHash, bytes32 key, uint256 index)",
)

/** How far back to scan L1 for a deposit whose receipt never reached disk. */
const L1_RECOVERY_SCAN_BLOCKS = 50_000n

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
  | { kind: "refuel" }

/**
 * Which transaction this run owes, given what is on chain. Phase-ordered, not a predicate list:
 * an instance that is not yet whole is completed before its balance is allowed to decide anything,
 * because the transaction that completes it is also the one that funds it.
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
  return inv.balance < threshold ? { kind: "refuel" } : { kind: "ready" }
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
  l1: ExtendedViemWalletClient
  store: BootstrapClaimStore
  /** Sandbox/testnet only: top the L1 funder up before a deposit. Omitted in production. */
  ensureL1Balance?: (amount: bigint) => Promise<void>
  /**
   * Block until an L1→L2 message is consumable. Tx-driven chains need blocks driven; wall-clock
   * chains only need polling — the caller knows which it is.
   */
  awaitMessageReady: (messageHash: Fr) => Promise<void>
}

export interface BootstrapResult {
  instance: ContractInstanceWithAddress
  artifact: ContractArtifact
  /** True when this run published or initialised the instance, as opposed to finding it whole. */
  created: boolean
}

/** Derive the counterfactual. Universal deploy: the address must not depend on who sends. */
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

/**
 * Everything the address derives from. A record carrying a different fingerprint belongs to a
 * different FPC, so its bridged funds are not ours to claim — keyed by network/slot rather than by
 * address, precisely so a superseded record stays visible instead of vanishing with its address.
 */
export function bootstrapFingerprint(
  instance: ContractInstanceWithAddress,
  params: BootstrapParams,
): string {
  return [
    instance.currentContractClassId.toString(),
    instance.address.toString(),
    params.salt.toString(),
    params.maxFee.toString(),
  ].join(":")
}

/** Bring a PasswordFPC into existence, or top it up, without the admin holding any fee juice. */
export async function bootstrapPasswordFpc(
  deps: BootstrapDeps,
  params: BootstrapParams,
): Promise<BootstrapResult> {
  const adminAddress = deps.admin.getAddress()
  const instance = await derivePasswordFpcInstance(params, adminAddress)
  const fingerprint = bootstrapFingerprint(instance, params)
  log.info(`PasswordFPC counterfactual ${instance.address.toString()}`)

  // The FPC must be known to this PXE before anything simulates against it.
  await deps.wallet.registerContract(instance, params.artifact)

  const inventory = await inventoryPasswordFpc(deps, instance, params)
  const action = planBootstrap(inventory, params.threshold)

  if (action.kind === "ready") {
    log.info(`PasswordFPC is whole with ${inventory.balance} fee juice — nothing to do`)
    return { instance, artifact: params.artifact, created: false }
  }

  const claim = await obtainClaim(deps, params, instance, fingerprint)

  if (action.kind === "refuel") {
    await sendRefuel(deps, params, instance, claim)
    await deps.store.clear(fingerprint)
    return { instance, artifact: params.artifact, created: false }
  }

  await sendBootstrapBatch(deps, params, instance, claim, action)
  await deps.store.clear(fingerprint)
  return { instance, artifact: params.artifact, created: true }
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

async function feeJuiceBalance(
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

/** A claim this run may spend: resumed from disk when one is pending, otherwise freshly bridged. */
interface PendingClaim {
  claimAmount: bigint
  claimSecret: Fr
  messageLeafIndex: bigint
}

async function obtainClaim(
  deps: BootstrapDeps,
  params: BootstrapParams,
  instance: ContractInstanceWithAddress,
  fingerprint: string,
): Promise<PendingClaim> {
  return await deps.store.withLock(async () => {
    const existing = await deps.store.load(fingerprint)
    if (existing) {
      const secret = Fr.fromHexString(existing.claimSecret)
      const resolved = existing.messageHash
        ? {
            messageHash: Fr.fromHexString(existing.messageHash),
            messageLeafIndex: BigInt(existing.messageLeafIndex!),
          }
        : // Broadcast succeeded but the receipt never reached disk: the deposit is identified by
          // its secret hash, so L1 logs can still resolve it.
          await recoverDeposit(deps, instance.address, existing.claimSecretHash, BigInt(existing.amount))

      if (resolved) {
        if (await isClaimConsumed(deps.node, resolved.messageHash, secret)) {
          log.info("persisted claim already consumed on chain — dropping it")
          await deps.store.clear(fingerprint)
        } else {
          log.info(`resuming persisted claim (leaf ${resolved.messageLeafIndex})`)
          await deps.awaitMessageReady(resolved.messageHash)
          return {
            claimAmount: BigInt(existing.amount),
            claimSecret: secret,
            messageLeafIndex: resolved.messageLeafIndex,
          }
        }
      } else {
        // The deposit never landed. The staged secret is still ours, so re-submitting with it is
        // idempotent rather than a second, unclaimable bridge.
        log.warn("staged claim has no deposit on L1 — re-submitting with the same secret")
        return await depositAndPersist(deps, params, instance, fingerprint, secret)
      }
    }
    return await depositAndPersist(deps, params, instance, fingerprint)
  })
}

async function depositAndPersist(
  deps: BootstrapDeps,
  params: BootstrapParams,
  instance: ContractInstanceWithAddress,
  fingerprint: string,
  reuseSecret?: Fr,
): Promise<PendingClaim> {
  const [generated, generatedHash] = await generateClaimSecret()
  const claimSecret = reuseSecret ?? generated
  const claimSecretHash = reuseSecret ? await computeSecretHash(reuseSecret) : generatedHash

  const { l1ContractAddresses } = await deps.node.getNodeInfo()
  const portalAddress = l1ContractAddresses.feeJuicePortalAddress.toString() as Hex

  // Staged BEFORE the L1 send: a message is claimed by its secret, not by its recipient, so a
  // crash between broadcast and persistence would strand the deposit permanently.
  await deps.store.stage(fingerprint, {
    claimSecret: claimSecret.toString(),
    claimSecretHash: claimSecretHash.toString(),
    recipient: instance.address.toString(),
    amount: params.bridgeAmount.toString(),
    portal: portalAddress,
    l1ChainId: await deps.l1.getChainId(),
  })

  await deps.ensureL1Balance?.(params.bridgeAmount)
  const resolved = await approveAndDeposit(
    deps,
    params,
    instance.address,
    portalAddress,
    claimSecretHash,
  )

  await deps.store.enrich(fingerprint, {
    messageHash: resolved.messageHash.toString(),
    messageLeafIndex: resolved.messageLeafIndex.toString(),
  })
  await deps.awaitMessageReady(resolved.messageHash)

  return {
    claimAmount: params.bridgeAmount,
    claimSecret,
    messageLeafIndex: resolved.messageLeafIndex,
  }
}

async function approveAndDeposit(
  deps: BootstrapDeps,
  params: BootstrapParams,
  recipient: AztecAddress,
  portalAddress: Hex,
  secretHash: Fr,
): Promise<{ messageHash: Fr; messageLeafIndex: bigint }> {
  const { l1ContractAddresses } = await deps.node.getNodeInfo()
  const token = getContract({
    address: l1ContractAddresses.feeJuiceAddress.toString() as Hex,
    abi: [
      parseAbiItem("function approve(address spender, uint256 amount) returns (bool)"),
      parseAbiItem("function balanceOf(address account) view returns (uint256)"),
    ],
    client: deps.l1,
  })
  const held = await token.read.balanceOf([deps.l1.account.address])
  if (held < params.bridgeAmount) {
    throw new Error(
      `L1 funder ${deps.l1.account.address} holds ${held} fee juice, needs ${params.bridgeAmount}`,
    )
  }
  const approveHash = await token.write.approve([portalAddress, params.bridgeAmount])
  const approveReceipt = await deps.l1.waitForTransactionReceipt({ hash: approveHash })
  if (approveReceipt.status !== "success") {
    throw new Error(`fee-juice approve reverted (${approveHash})`)
  }

  const args = [recipient.toString(), params.bridgeAmount, secretHash.toString()] as const
  // Simulate first: a reverted deposit would otherwise surface much later as a missing L1 log,
  // pointing at the wrong thing entirely.
  await deps.l1.simulateContract({
    address: portalAddress,
    abi: FeeJuicePortalAbi,
    functionName: "depositToAztecPublic",
    args,
    account: deps.l1.account,
  })

  log.info(`depositing ${params.bridgeAmount} to ${recipient.toString()}`)
  const depositHash = await deps.l1.sendTransaction({
    to: portalAddress,
    data: encodeFunctionData({ abi: FeeJuicePortalAbi, functionName: "depositToAztecPublic", args }),
  })
  const depositReceipt = await deps.l1.waitForTransactionReceipt({ hash: depositHash })
  if (depositReceipt.status !== "success") {
    throw new Error(`fee-juice deposit reverted (${depositHash}) — nothing was bridged`)
  }

  // Read the message out of the receipt rather than querying logs: the client's block number lags
  // the receipt, so a log query bounded by it can miss the block the deposit just landed in.
  const [event] = parseEventLogs({
    abi: FeeJuicePortalAbi,
    eventName: "DepositToAztecPublic",
    logs: depositReceipt.logs,
  })
  if (!event) {
    throw new Error(`deposit ${depositHash} mined without a DepositToAztecPublic event`)
  }
  const { key, index } = event.args as { key: Hex; index: bigint }
  return { messageHash: Fr.fromHexString(key), messageLeafIndex: index }
}

/** Resolve a deposit from L1 logs by its exact secret hash, recipient and amount. */
async function recoverDeposit(
  deps: BootstrapDeps,
  recipient: AztecAddress,
  secretHash: string,
  amount: bigint,
): Promise<{ messageHash: Fr; messageLeafIndex: bigint } | undefined> {
  const { l1ContractAddresses } = await deps.node.getNodeInfo()
  const latest = await deps.l1.getBlockNumber({ cacheTime: 0 })
  const logs = await deps.l1.getLogs({
    address: l1ContractAddresses.feeJuicePortalAddress.toString() as Hex,
    event: DEPOSIT_TO_AZTEC_PUBLIC,
    args: { to: recipient.toString() as Hex },
    fromBlock: latest > L1_RECOVERY_SCAN_BLOCKS ? latest - L1_RECOVERY_SCAN_BLOCKS : 0n,
    // Not the fetched number: the client's view of the tip can lag a block that already mined.
    toBlock: "latest",
  })
  const wanted = secretHash.toLowerCase()
  for (const entry of logs) {
    const { amount: logged, key, index, secretHash: loggedHash } = entry.args
    if (key === undefined || index === undefined) continue
    if (loggedHash?.toLowerCase() !== wanted) continue
    if (logged !== amount) continue
    return { messageHash: Fr.fromHexString(key), messageLeafIndex: index }
  }
  return undefined
}

async function isClaimConsumed(node: AztecNode, messageHash: Fr, secret: Fr): Promise<boolean> {
  const { feeJuice } = await node.getProtocolContractAddresses()
  const nullifier = await siloNullifier(
    feeJuice,
    await computeFeeJuiceMessageNullifier(messageHash, secret),
  )
  return (await node.getNullifierMembershipWitness("latest", nullifier)) !== undefined
}

async function bootstrapGasSettings(node: AztecNode): Promise<GasSettings> {
  const { txsLimits } = await node.getNodeInfo()
  return GasSettings.fallback({
    maxFeesPerGas: await getBlockBaseMaxFees(node),
    gasLimits: Gas.from(txsLimits.gas),
  })
}

/**
 * The batch that brings the FPC into existence and pays for itself.
 *
 * Order is load-bearing. Sequencers admit only allow-listed public calls while setup is open, and
 * the fee-juice claim is on that list while ordinary publications are not — so the claim goes
 * first, and the publications must land after `constructor_and_pay` closes setup, which is why
 * they are deferred out of the deploy request rather than left inside it.
 */
async function sendBootstrapBatch(
  deps: BootstrapDeps,
  params: BootstrapParams,
  instance: ContractInstanceWithAddress,
  claim: PendingClaim,
  action: Extract<BootstrapAction, { kind: "build" }>,
): Promise<void> {
  const sender = deps.admin.getAddress()
  const gasSettings = await bootstrapGasSettings(deps.node)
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
 * Top-of-stack `refuel`. It asserts `msg_sender` is none, so wrapping it in the admin's account
 * entrypoint reverts — which is the point: inside a wrapper its fee cap would subsidise the
 * wrapper's other calls. Hence a NO_FROM payload naming the FPC as the explicit fee payer, unlike
 * every other transaction here, which the admin signs.
 */
async function sendRefuel(
  deps: BootstrapDeps,
  params: BootstrapParams,
  instance: ContractInstanceWithAddress,
  claim: PendingClaim,
): Promise<void> {
  const { Contract } = await import("@aztec/aztec.js/contracts")
  const contract = await Contract.at(instance.address, params.artifact, deps.wallet)
  const requested = await contract.methods
    .refuel!(claim.claimAmount, claim.claimSecret, claim.messageLeafIndex)
    .request()

  log.info(`refuelling ${instance.address.toString()} with ${claim.claimAmount}`)
  await deps.wallet.sendTx(
    new ExecutionPayload(
      requested.calls,
      requested.authWitnesses,
      requested.capsules,
      requested.extraHashedArgs,
      instance.address,
    ),
    { from: "NO_FROM", fee: { gasSettings: await bootstrapGasSettings(deps.node) } } as never,
  )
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
  const gasSettings = await bootstrapGasSettings(node)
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
