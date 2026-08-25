/**
 * Self-funded PasswordFPC bootstrap — the step that runs before `runDeployment`.
 *
 * The deploy admin is a governance key and must never hold fee juice, so the FPC that pays for the
 * deploy cannot be paid for by the admin. Instead fee juice is bridged to the FPC's counterfactual
 * address and the deploying transaction claims it and spends from it, with the FPC naming itself
 * fee payer from inside its own constructor.
 *
 * Creation and crash-resume only. Refilling a live FPC is an operator action with its own script:
 * nobody runs a deploy in order to top up an FPC, and folding it in would make every deploy carry a
 * bridge it almost never needs.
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
import {
  encodeFunctionData,
  getContract,
  keccak256,
  parseAbiItem,
  parseEventLogs,
  type Hex,
} from "viem"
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
  | { kind: "empty" }

/**
 * Which transaction this run owes, given what is on chain. Phase-ordered, not a predicate list:
 * an instance that is not yet whole is completed before its balance is allowed to decide anything,
 * because the transaction that completes it is also the one that funds it.
 *
 * Topping a live FPC up is deliberately NOT here. Nobody runs a deploy in order to refill an FPC,
 * and folding it in would make every deploy carry a bridge it almost never needs. A live reserve
 * that has run dry is reported, not repaired.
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

/**
 * Bring a PasswordFPC into existence without the admin holding any fee juice.
 *
 * Creation only. A live FPC is used as-is; refilling one is an operator action with its own script,
 * not something a deploy should carry.
 */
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

  // Everything from inventory through clearing the claim runs under one lock: two concurrent
  // deploys that both inventoried an incomplete instance would otherwise each bridge, and the
  // loser's deposit would be stranded behind a batch that no longer applies.
  return await deps.store.withLock(async () => {
    // Reconcile persistence FIRST, before any balance or inventory decides anything. A record left
    // by a bootstrap that mined but died before clearing must be dropped here — otherwise it
    // survives forever and a later derivation change reports it as an orphan, deadlocking deploys
    // on a deposit that was actually spent.
    await reconcileClaim(deps, instance, fingerprint)

    // A record under a different fingerprint belongs to a PasswordFPC this run will never deploy
    // again — its deposit is real money that nothing else will ever claim. Refuse rather than
    // bridge past it. Checked after reconciliation so a spent record is never mistaken for one.
    const orphans = await deps.store.foreign(fingerprint)
    if (orphans.length > 0) {
      const lines = orphans.map(
        (o) => `  ${o.claim.amount} to ${o.claim.recipient} (fingerprint ${o.fingerprint})`,
      )
      throw new Error(
        `the claim store holds ${orphans.length} deposit(s) for a different PasswordFPC derivation:\n` +
          `${lines.join("\n")}\n` +
          `Something address-affecting changed (password, class id, max fee, admin or slot). Claim ` +
          `or write those off before bridging again — the deploy will not abandon them silently.`,
      )
    }

    const inventory = await inventoryPasswordFpc(deps, instance, params)
    const action = planBootstrap(inventory, params.threshold)
    // Survives reconciliation only if it is a real, unconsumed deposit.
    const pending = await deps.store.load(fingerprint)

    if (action.kind !== "build") {
      // The instance needs nothing, but a live deposit is addressed to it. Say so — silently
      // returning would leave bridged juice that only an operator now knows to claim.
      if (pending) {
        throw new Error(
          `PasswordFPC ${instance.address.toString()} needs no deployment, but an unclaimed ` +
            `deposit of ${pending.amount} is still outstanding for it. Claim it (refuel) or clear ` +
            `the record before re-running.`,
        )
      }
      if (action.kind === "empty") {
        throw new Error(
          `PasswordFPC ${instance.address.toString()} is live but its reserve is empty, and every ` +
            `step of this deploy pays through it. Top it up (refuel) before re-running.`,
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

    // An incomplete instance that already holds fee juice means a previous batch consumed its
    // claim (the credit is non-revertible) and then reverted. Bridging again would double-fund it
    // and the replayed initializer would revert anyway, so stop and let an operator look.
    if (inventory.balance > 0n && !pending) {
      throw new Error(
        `PasswordFPC ${instance.address.toString()} is incomplete but already holds ` +
          `${inventory.balance} fee juice — a previous bootstrap consumed its claim and then ` +
          `failed. Bridging again would double-fund it; inspect the instance before re-running.`,
      )
    }

    const claim = await obtainClaim(deps, params, instance, fingerprint)
    await sendBootstrapBatch(deps, params, instance, claim, action)
    await deps.store.clear(fingerprint)
    return { instance, artifact: params.artifact, created: true }
  })
}

/** Drop a persisted claim whose message the chain shows as already consumed. */
async function reconcileClaim(
  deps: BootstrapDeps,
  instance: ContractInstanceWithAddress,
  fingerprint: string,
): Promise<void> {
  const existing = await deps.store.load(fingerprint)
  if (!existing?.messageHash) return
  const consumed = await isClaimConsumed(
    deps.node,
    Fr.fromHexString(existing.messageHash),
    Fr.fromHexString(existing.claimSecret),
  )
  if (consumed) {
    log.info("persisted claim was already consumed on chain — dropping it")
    await deps.store.clear(fingerprint)
  }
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
  // The caller already holds the store lock for the whole inventory-through-clear sequence.
  {
    const existing = await deps.store.load(fingerprint)
    if (existing) {
      // The record is only ours if it was made against this portal and chain; a changed RPC or
      // rollup would otherwise have us scan the wrong portal and overwrite a live record.
      const chainId = await deps.l1.getChainId()
      const { l1ContractAddresses } = await deps.node.getNodeInfo()
      const portalNow = l1ContractAddresses.feeJuicePortalAddress.toString().toLowerCase()
      if (existing.l1ChainId !== chainId || existing.portal.toLowerCase() !== portalNow) {
        throw new Error(
          `the staged claim was made against chain ${existing.l1ChainId} portal ${existing.portal}, ` +
            `but this run targets chain ${chainId} portal ${portalNow}. Resolve it there first.`,
        )
      }
      const secret = Fr.fromHexString(existing.claimSecret)
      const resolved = existing.messageHash
        ? {
            messageHash: Fr.fromHexString(existing.messageHash),
            messageLeafIndex: BigInt(existing.messageLeafIndex!),
          }
        : // Broadcast succeeded but the receipt never reached disk: the deposit is identified by
          // its secret hash, so L1 logs can still resolve it.
          await recoverDeposit(
            deps,
            instance.address,
            existing.claimSecretHash,
            BigInt(existing.amount),
            existing.l1BlockAtStage ? BigInt(existing.l1BlockAtStage) : undefined,
          )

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
      } else if (existing.depositTxHash) {
        // Broadcast, but no mined log yet. Re-sending would mine a SECOND message at a different
        // inbox index — same secret, different messageHash — and the record can only ever claim
        // one. So wait on the transaction we know about instead.
        log.warn(`deposit ${existing.depositTxHash} broadcast but unresolved — waiting on it`)
        const receipt = await deps.l1.waitForTransactionReceipt({
          hash: existing.depositTxHash as Hex,
        })
        if (receipt.status !== "success") {
          throw new Error(
            `deposit ${existing.depositTxHash} reverted; clear ${fingerprint} from the claim store to bridge again`,
          )
        }
        const [event] = parseEventLogs({
          abi: FeeJuicePortalAbi,
          eventName: "DepositToAztecPublic",
          logs: receipt.logs,
        })
        if (!event) throw new Error(`deposit ${existing.depositTxHash} mined without its event`)
        const { key, index } = event.args as { key: Hex; index: bigint }
        await deps.store.enrich(fingerprint, {
          messageHash: key,
          messageLeafIndex: index.toString(),
        })
        await deps.awaitMessageReady(Fr.fromHexString(key))
        return { claimAmount: BigInt(existing.amount), claimSecret: secret, messageLeafIndex: index }
      } else {
        // Staged but never broadcast, so no deposit exists and the secret is still unused.
        log.warn("staged claim was never broadcast — bridging with the same secret")
        return await depositAndPersist(deps, params, instance, fingerprint, secret)
      }
    }
    return await depositAndPersist(deps, params, instance, fingerprint)
  }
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
    // Anchors the recovery scan: a fixed lookback silently stops finding an old deposit.
    l1BlockAtStage: (await deps.l1.getBlockNumber({ cacheTime: 0 })).toString(),
  })

  await deps.ensureL1Balance?.(params.bridgeAmount)
  const resolved = await approveAndDeposit(
    deps,
    params,
    instance.address,
    portalAddress,
    claimSecretHash,
    // Persisted the instant the deposit is broadcast, before it mines: a pending deposit is
    // invisible to a log scan, and a retry that re-sent it would create a second message that the
    // single stored record could never claim.
    async (hash) => await deps.store.enrich(fingerprint, { depositTxHash: hash }),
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
  onBroadcast: (hash: Hex) => Promise<void>,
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
  // Signed locally so the hash can be persisted BEFORE the transaction reaches any node. Sending
  // first and recording the returned hash leaves a window where the RPC has accepted a deposit
  // that nothing on disk knows about — and a retry would then bridge a second, unclaimable one.
  const request = await deps.l1.prepareTransactionRequest({
    to: portalAddress,
    data: encodeFunctionData({ abi: FeeJuicePortalAbi, functionName: "depositToAztecPublic", args }),
  } as never)
  const signed = await deps.l1.signTransaction(request as never)
  const depositHash = keccak256(signed)
  await onBroadcast(depositHash)
  await deps.l1
    .sendRawTransaction({ serializedTransaction: signed })
    .catch(async (err: unknown) => {
      // "already known" means a previous attempt broadcast this exact signed transaction.
      if (!/already known|known transaction/i.test(String(err))) throw err
      log.warn(`deposit ${depositHash} was already in the mempool — waiting on it`)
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
  fromBlock?: bigint,
): Promise<{ messageHash: Fr; messageLeafIndex: bigint } | undefined> {
  const { l1ContractAddresses } = await deps.node.getNodeInfo()
  const latest = await deps.l1.getBlockNumber({ cacheTime: 0 })
  const fallback = latest > L1_RECOVERY_SCAN_BLOCKS ? latest - L1_RECOVERY_SCAN_BLOCKS : 0n
  const logs = await deps.l1.getLogs({
    address: l1ContractAddresses.feeJuicePortalAddress.toString() as Hex,
    event: DEPOSIT_TO_AZTEC_PUBLIC,
    args: { to: recipient.toString() as Hex },
    fromBlock: fromBlock ?? fallback,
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
