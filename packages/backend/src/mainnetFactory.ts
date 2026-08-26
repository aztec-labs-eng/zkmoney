/**
 * Resolves the OxideAccountFactory a deploy will use, on any network. ClaimFPC binds the factory
 * immutably at configure time and a wrong factory derives a different account address for every
 * bootstrap key, so every candidate is validated on-chain against the network's declared chain id.
 *
 * This runs before the deploy can read ClaimFPC, so it produces a *candidate*, not a verdict: an
 * absent or code-free profile factory yields `kind: "none"` and lets the configured ClaimFPC — the
 * real authority — decide. Everything else fails closed here.
 */

import { L1_CHAIN_ID_BY_NETWORK, Network } from "@obsidion/core/constants"
import {
  OxideAccountFactoryAbi,
  OxideAccountFactoryBytecode,
  predictAccountAddressLocally,
} from "@oxide/l1-contracts"
import { formatEther, getContractAddress, type Address, type Hex } from "viem"

/** The exact arming value `factory provision` demands. A new factory forces a CLAIM_FPC_SALT bump. */
export const FACTORY_ARM_PHRASE = "deploy-a-new-mainnet-factory-and-bump-the-claim-fpc-salt"

/**
 * The factory address holds no code. Distinct from every other validation failure because it is the
 * one a caller may act on: the resolver defers to ClaimFPC instead of failing, and sandbox reads it
 * as "the chain was wiped". An RPC fault must never surface as this.
 */
export class FactoryCodeMissingError extends Error {
  constructor(readonly factory: Address) {
    super(`factory ${factory} reports no code`)
    this.name = "FactoryCodeMissingError"
  }
}

/** The subset of a viem PublicClient the resolver touches — injectable for tests. */
export interface FactoryChainReader {
  getChainId(): Promise<number>
  getCode(args: { address: Address }): Promise<Hex | undefined>
  readContract(args: {
    address: Address
    abi: typeof OxideAccountFactoryAbi
    functionName: "implementation" | "predictAccountAddress"
    args?: readonly [Address]
  }): Promise<Address>
}

/** Identity the consumer re-checks before use — a stale file must never decide a deploy. */
interface FactoryResolutionIdentity {
  network: Network
  /** The deployment's own profile id (CONFIG_PROFILE_ID), not the document consulted. */
  profileId?: string
  /** The predecessor document consulted on a generation roll, when it differs. */
  previousProfileId?: string
  versionId?: string
  sourceCommit?: string
  runId?: string
}

/**
 * Discriminated so "we found nothing usable" is a value rather than a throw: the resolver runs
 * before the deploy can read ClaimFPC, and ClaimFPC is the authority when it is configured. `none`
 * carries no address, which is what stops a consumer dereferencing one that was never resolved.
 */
export type FactoryResolution =
  | (FactoryResolutionIdentity & { kind: "resolved" | "created"; address: Address })
  | (FactoryResolutionIdentity & { kind: "none"; address?: undefined })

export interface ResolveMainnetFactoryInputs {
  /** The finalized previous profile document (unknown shape, validated here), or null if the store has none. */
  previousProfile: unknown
  /** Profile id the document was fetched under — recorded into the resolution. */
  profileId?: string
  adoptAddress?: string
  /** Arming is a provision-run concern; its presence here is an error, never a fallthrough. */
  armPhrase?: string
  client: FactoryChainReader
  /** Decides the viem chain, the expected L1 chain id, and the identity stamped on the result. */
  network: Network
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/

// Arbitrary: the derivation check compares the factory's own answer against ours, so any address
// works. Lower-case, which is what its EIP-55 checksum is — viem rejects a mis-cased address.
const PROBE_BOOTSTRAP: Address = "0x00000000000000000000000000000000000000ff"

function assertWellFormed(value: string, label: string): asserts value is Address {
  if (!ADDRESS_RE.test(value)) {
    throw new Error(`${label} is not a 20-byte hex address: ${value}`)
  }
  if (BigInt(value) === 0n) {
    throw new Error(
      `${label} is the zero address — ClaimFPC binds the factory immutably at configure time, ` +
        "so a zero value would weld a dead address into a config that cannot be fixed in place",
    )
  }
}

/**
 * Run on EVERY leg's result: live chain id, code at the factory and its implementation, and the
 * factory's own address derivation matching the local one the wallets use — a mismatch means
 * clients compute an address the factory never deploys to.
 */
export async function validateFactoryOnChain(
  client: FactoryChainReader,
  factory: Address,
  network: Network,
): Promise<void> {
  const expected = L1_CHAIN_ID_BY_NETWORK[network]
  const chainId = await client.getChainId()
  if (chainId !== expected) {
    throw new Error(
      `L1 RPC serves chain ${chainId}, refusing — ${network} declares ${expected}; check the RPC URL`,
    )
  }
  if (!(await client.getCode({ address: factory }))) {
    throw new FactoryCodeMissingError(factory)
  }
  const implementation = await client.readContract({
    address: factory,
    abi: OxideAccountFactoryAbi,
    functionName: "implementation",
  })
  if (!(await client.getCode({ address: implementation }))) {
    throw new Error(`factory ${factory} implementation ${implementation} reports no code`)
  }
  const onchain = await client.readContract({
    address: factory,
    abi: OxideAccountFactoryAbi,
    functionName: "predictAccountAddress",
    args: [PROBE_BOOTSTRAP],
  })
  const local = predictAccountAddressLocally(factory, PROBE_BOOTSTRAP)
  if (onchain.toLowerCase() !== local.toLowerCase()) {
    throw new Error(
      `address derivation mismatch: factory says ${onchain}, local derivation says ${local}`,
    )
  }
}

/**
 * The previous document's live factory. Absent slots return null (adopt is the remedy); a
 * malformed document fails closed — a shape error must never silently route to another leg.
 */
export function extractPreviousFactory(profile: unknown): { address: string; versionId: string } | null {
  if (profile === null || profile === undefined) return null
  if (typeof profile !== "object") throw new Error("previous profile is not a document")
  const doc = profile as { current?: unknown; versions?: unknown }
  if (typeof doc.current !== "string" || typeof doc.versions !== "object" || doc.versions === null) {
    throw new Error("previous profile lacks the current/versions pair — refusing to interpret it")
  }
  const version = (doc.versions as Record<string, unknown>)[doc.current]
  if (version === undefined) {
    throw new Error(`previous profile's current ("${doc.current}") names no version it carries`)
  }
  if (typeof version !== "object" || version === null) {
    throw new Error(`previous profile version "${doc.current}" is not an object`)
  }
  const contracts = (version as { contracts?: unknown }).contracts
  if (contracts === undefined) return null
  if (typeof contracts !== "object" || contracts === null) {
    throw new Error(`previous profile version "${doc.current}" carries a malformed contracts map`)
  }
  const entry = (contracts as Record<string, unknown>).accountFactory
  if (entry === undefined) return null
  if (typeof entry !== "object" || entry === null || typeof (entry as { address?: unknown }).address !== "string") {
    throw new Error(`previous profile's accountFactory entry is malformed`)
  }
  return { address: (entry as { address: string }).address, versionId: doc.current }
}

export async function resolveMainnetFactory(
  inputs: ResolveMainnetFactoryInputs,
): Promise<FactoryResolution> {
  const { adoptAddress, armPhrase, client } = inputs

  if (armPhrase !== undefined && armPhrase !== "") {
    if (adoptAddress) {
      throw new Error("adopt and arming inputs together are contradictory — pass exactly one")
    }
    throw new Error(
      "arming is not a deploy input — provision a new factory with 'deployctl factory provision', " +
        "then adopt the reported address on the next deploy",
    )
  }

  const { network } = inputs
  const identity = { network, profileId: inputs.profileId }

  const previous = extractPreviousFactory(inputs.previousProfile)
  if (previous) assertWellFormed(previous.address, "previous profile accountFactory")

  if (previous && adoptAddress) {
    if (previous.address.toLowerCase() !== adoptAddress.toLowerCase()) {
      throw new Error(
        `previous profile carries factory ${previous.address} but the adopt input names ` +
          `${adoptAddress} — refusing to pick one; drop the adopt input or supersede deliberately`,
      )
    }
  }

  // A profile factory that is absent, or present with no code, defers to ClaimFPC rather than
  // failing here — the deploy reads the configured instance and that is the authority. Every other
  // validation failure stays fatal: adoption rescues a dead factory, never a malformed one.
  if (previous) {
    const address = previous.address as Address
    if (await deferrable(() => validateFactoryOnChain(client, address, network))) {
      return { ...identity, kind: "none" }
    }
    return { ...identity, kind: "resolved", address, versionId: previous.versionId }
  }

  if (adoptAddress) {
    assertWellFormed(adoptAddress, "adopt input")
    if (await deferrable(() => validateFactoryOnChain(client, adoptAddress, network))) {
      return { ...identity, kind: "none" }
    }
    return { ...identity, kind: "resolved", address: adoptAddress }
  }

  return { ...identity, kind: "none" }
}

export interface SelectFactoryInputs {
  /** What the deployed ClaimFPC reports, or null when it has no code / is unconfigured. */
  boundFactory: string | null
  /** What the resolver produced, or undefined when it deferred (`kind: "none"`). */
  candidate: string | undefined
  claimFpcAddress: string
  client: FactoryChainReader
  network: Network
  announce?: (message: string) => void
}

/**
 * Which factory the deploy uses. A configured ClaimFPC's `factory_address` wins outright: it is
 * immutable and is what that instance verifies every NameClaim signature against, so it IS the
 * tier's factory regardless of what the resolver found. That is what makes a torn run recoverable
 * — the address a dead run bound is still readable off the chain — and it is why deleting the
 * adopt input costs nothing.
 */
export async function selectFactoryForDeploy(inputs: SelectFactoryInputs): Promise<string> {
  const { boundFactory, candidate, claimFpcAddress, client, network } = inputs
  const announce = inputs.announce ?? ((message: string) => console.log(message))

  if (boundFactory) {
    // `configure` accepts its config without validating the factory, so this is untrusted input.
    assertWellFormed(boundFactory, "ClaimFPC's bound factory")
    await validateFactoryOnChain(client, boundFactory, network)
    if (!candidate || boundFactory.toLowerCase() !== candidate.toLowerCase()) {
      announce(
        `⚠️  adopting the factory ClaimFPC ${claimFpcAddress} is already bound to: ${boundFactory}` +
          `${candidate ? ` (this run resolved ${candidate})` : " (this run resolved none)"}. ` +
          "It is immutable, so it is this tier's real factory. Moving it needs a new ClaimFPC, " +
          "which needs a fresh salt from oxide and an FPCFunderDAI redeploy.",
      )
    }
    return boundFactory
  }

  if (candidate) return candidate

  throw new Error(
    `no account factory for ${network}: ClaimFPC ${claimFpcAddress} is not configured and no ` +
      "usable factory was resolved. Dispatch with new_factory to create one.",
  )
}

/** Runs `check`; true when it failed only because the address holds no code. Rethrows otherwise. */
async function deferrable(check: () => Promise<void>): Promise<boolean> {
  try {
    await check()
    return false
  } catch (error) {
    if (error instanceof FactoryCodeMissingError) return true
    throw error
  }
}

/**
 * Consumer-side read of the persisted resolution — the deploy never re-decides what the gate
 * resolved. Fail-closed: any identity the consumer knows (commit, run, profile) must MATCH in the
 * file; one that omits it is foreign or hand-written, not a pass.
 */
export function readFactoryResolution(
  raw: string,
  expected: { network: Network; sourceCommit?: string; runId?: string; profileId?: string },
): FactoryResolution {
  const parsed = JSON.parse(raw) as Partial<FactoryResolution> & { address?: unknown }
  if (parsed.network !== expected.network) {
    throw new Error(
      `factory resolution is for network ${String(parsed.network)}, this deploy is ${expected.network}`,
    )
  }
  if (parsed.kind !== "resolved" && parsed.kind !== "created" && parsed.kind !== "none") {
    throw new Error(`factory resolution carries an unknown kind (${String(parsed.kind)})`)
  }
  if (parsed.kind === "none") {
    if (parsed.address !== undefined) {
      throw new Error("factory resolution is kind 'none' but carries an address")
    }
  } else if (typeof parsed.address !== "string") {
    throw new Error("factory resolution is malformed — no address")
  } else {
    assertWellFormed(parsed.address, "resolved factory")
  }
  const identity = (name: "sourceCommit" | "runId" | "profileId") => {
    const want = expected[name]
    if (!want) return
    if (parsed[name] !== want) {
      throw new Error(
        `factory resolution ${name} is ${String(parsed[name])}, this deploy expects ${want} — re-run the resolver`,
      )
    }
  }
  identity("sourceCommit")
  identity("runId")
  identity("profileId")
  return parsed as FactoryResolution
}

/** The write side of a viem WalletClient the provision leg touches — injectable for tests. */
export interface FactoryChainWriter {
  deployContract(args: { abi: typeof OxideAccountFactoryAbi; bytecode: Hex }): Promise<Hex>
}

interface Receipt {
  contractAddress?: Address | null | undefined
  blockNumber?: bigint
  blockHash?: Hex
}

export interface ProvisionChainReader extends FactoryChainReader {
  getBalance(args: { address: Address }): Promise<bigint>
  getTransactionCount(args: { address: Address; blockTag: "pending" }): Promise<number>
  estimateGas(args: { account: Address; data: Hex }): Promise<bigint>
  waitForTransactionReceipt(args: { hash: Hex }): Promise<Receipt>
  getBlockNumber(): Promise<bigint>
  /** Finality confirmation off sandbox; `number` is null while a tag has no block yet. */
  getBlock?(args: { blockTag: "finalized" }): Promise<{ number: bigint | null }>
  /** Re-read after finalization to confirm the receipt's block is still the canonical one. */
  getTransactionReceipt?(args: { hash: Hex }): Promise<Receipt>
}

export interface ProvisionInputs {
  client: ProvisionChainReader
  wallet: FactoryChainWriter
  deployer: { address: Address }
  /** true = report chain/funding/nonce/predictions/gas and stop; nothing broadcasts. */
  dryRun: boolean
  report?: (key: string, value: string | number | bigint) => void
  /** Expected L1 chain id derives from this — a mis-pointed RPC must not spend a real CREATE. */
  network: Network
  /** Injected so the finality wait is testable without real time passing. */
  sleep?: (ms: number) => Promise<void>
  /** Fail-closed bound on the finality wait. */
  finalityTimeoutMs?: number
}

const FINALITY_POLL_MS = 15_000
const FINALITY_TIMEOUT_MS = 40 * 60 * 1000

/**
 * A reorged CREATE whose L2 `configure` survives binds ClaimFPC immutably to an address with no
 * code — unrecoverable without a fresh salt, and categorically worse than the wasted factory a
 * crash costs. So off sandbox the address is not handed on until its block is finalized and the
 * receipt still names that block. Sandbox skips it: anvil never advances a `finalized` tag.
 */
async function awaitCanonical(
  client: ProvisionChainReader,
  hash: Hex,
  receipt: Receipt,
  network: Network,
  report: (key: string, value: string | number | bigint) => void,
  sleep: (ms: number) => Promise<void>,
  timeoutMs: number,
): Promise<void> {
  if (network === Network.SANDBOX) return
  const block = receipt.blockNumber
  if (block === undefined || !receipt.blockHash) {
    throw new Error(`creation ${hash} produced a receipt without a block — cannot confirm finality`)
  }
  if (!client.getBlock || !client.getTransactionReceipt) {
    throw new Error("the L1 client cannot confirm finality — refusing to bind an unfinalized factory")
  }
  const deadline = timeoutMs
  let waited = 0
  for (;;) {
    const finalized = (await client.getBlock({ blockTag: "finalized" })).number
    if (finalized !== null && finalized >= block) break
    if (waited >= deadline) {
      throw new Error(
        `factory creation ${hash} did not finalize within ${Math.round(deadline / 60000)} minutes ` +
          `(block ${block}, finalized ${String(finalized)}) — refusing to bind it`,
      )
    }
    await sleep(FINALITY_POLL_MS)
    waited += FINALITY_POLL_MS
  }
  const confirmed = await client.getTransactionReceipt({ hash })
  if (confirmed.blockHash !== receipt.blockHash) {
    throw new Error(
      `creation ${hash} was reorged: it landed in ${receipt.blockHash} but now reports ` +
        `${String(confirmed.blockHash)} — do not bind this factory`,
    )
  }
  report("finalizedBlock", block)
}

/**
 * Provision-only fresh deploy. The address is a pure function of (deployer, pending nonce) —
 * predicted and logged BEFORE submission, tx hash immediately AFTER, so no failure leaves an
 * unidentified live factory. Never proceeds into ClaimFPC: adoption is a separate run.
 */
export async function provisionMainnetFactory(inputs: ProvisionInputs): Promise<Address | null> {
  const { client, wallet, deployer, dryRun, network } = inputs
  const report = inputs.report ?? ((key, value) => console.log(`${key}=${value}`))

  // Independent of validateFactoryOnChain's check: this one guards the broadcast itself.
  const expectedChainId = L1_CHAIN_ID_BY_NETWORK[network]
  const chainId = await client.getChainId()
  if (chainId !== expectedChainId) {
    throw new Error(
      `L1 RPC serves chain ${chainId}, refusing to create — ${network} declares ${expectedChainId}`,
    )
  }

  report("deployer", deployer.address)
  report("balance", `${formatEther(await client.getBalance({ address: deployer.address }))} ETH`)

  // `pending` matches the nonce the wallet sends with; against a deployer with an in-flight tx,
  // `latest` names a different address — the opposite of recovery.
  const nonce = await client.getTransactionCount({ address: deployer.address, blockTag: "pending" })
  report("deployerNonce", nonce)

  // Logged pre-broadcast so a mid-flight failure still names the contract that landed.
  const predictedFactory = getContractAddress({ from: deployer.address, nonce: BigInt(nonce) })
  report("predictedFactory", predictedFactory)
  // The factory's constructor deploys OxideAccount as its own first creation, hence nonce 1.
  report("predictedImplementation", getContractAddress({ from: predictedFactory, nonce: 1n }))

  if (dryRun) {
    try {
      report(
        "estimatedGas",
        await client.estimateGas({ account: deployer.address, data: OxideAccountFactoryBytecode }),
      )
    } catch (error) {
      const detail = (error as Error).message.split("\n")[0]
      throw new Error(`gas estimate failed — is ${deployer.address} funded? (${detail})`)
    }
    report("dryRun", "nothing broadcast; the predictions hold only while the nonce does")
    return null
  }

  const hash = await wallet.deployContract({
    abi: OxideAccountFactoryAbi,
    bytecode: OxideAccountFactoryBytecode,
  })
  report("transactionHash", hash)

  const receipt = await client.waitForTransactionReceipt({ hash })
  const factory = receipt.contractAddress
  if (!factory) throw new Error(`creation ${hash} landed without a contract address`)
  report("factory", factory)
  report("block", await client.getBlockNumber())
  if (factory.toLowerCase() !== predictedFactory.toLowerCase()) {
    throw new Error(
      `deployed factory ${factory} does not match prediction ${predictedFactory} — ` +
        "another transaction moved the nonce; verify by hand before adopting either address",
    )
  }

  await awaitCanonical(
    client,
    hash,
    receipt,
    network,
    report,
    inputs.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    inputs.finalityTimeoutMs ?? FINALITY_TIMEOUT_MS,
  )
  await validateFactoryOnChain(client, factory, network)
  report("verified", "ok")
  return factory
}
