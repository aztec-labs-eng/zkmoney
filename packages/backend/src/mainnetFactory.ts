/**
 * Resolves the mainnet OxideAccountFactory for a deploy. ClaimFPC binds the factory and its clone
 * implementation immutably at configure time, and the factory fixes `implementation` as a
 * constructor immutable — a wrong or accidentally-fresh factory derives a different account
 * address for every bootstrap key. So resolution is a ladder where the catastrophic path cannot
 * be reached by accident:
 *
 *   1. the previous published profile version's `accountFactory` (find — don't redeploy)
 *   2. an explicitly adopted address, validated on-chain
 *   3. fail closed, naming both escape hatches
 *
 * A genuinely NEW factory is provisioned by `provisionMainnetFactory` in a run of its own
 * (`deployctl factory provision`): it deploys, reports, and stops — adoption is a second,
 * deliberate run. Every leg passes the same on-chain validation; conflicting inputs are rejected
 * rather than resolved by precedence.
 */

import { L1_CHAIN_ID } from "@obsidion/core/constants"
import {
  OxideAccountFactoryAbi,
  OxideAccountFactoryBytecode,
  predictAccountAddressLocally,
} from "@oxide/l1-contracts"
import { formatEther, getContractAddress, type Address, type Hex } from "viem"

/** The exact arming value `factory provision` demands. A new factory forces a CLAIM_FPC_SALT bump. */
export const FACTORY_ARM_PHRASE = "deploy-a-new-mainnet-factory-and-bump-the-claim-fpc-salt"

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

export interface FactoryResolution {
  address: Address
  leg: "previous-profile" | "adopt"
  /** Identity the consumer re-checks before use — a stale file must never decide a deploy. */
  network: "mainnet"
  /** The deployment's own profile id (CONFIG_PROFILE_ID), not the document consulted. */
  profileId?: string
  /** The predecessor document consulted on a generation roll, when it differs. */
  previousProfileId?: string
  versionId?: string
  sourceCommit?: string
  runId?: string
}

export interface ResolveMainnetFactoryInputs {
  /** The finalized previous profile document (unknown shape, validated here), or null if the store has none. */
  previousProfile: unknown
  /** Profile id the document was fetched under — recorded into the resolution. */
  profileId?: string
  adoptAddress?: string
  /** Arming is a provision-run concern; its presence here is an error, never a fallthrough. */
  armPhrase?: string
  client: FactoryChainReader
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
 * The full on-chain validation set, run on EVERY leg's result: the RPC decides which chain a key
 * signs for, so the fence reads the live chain id; the factory and its reported implementation
 * must both carry code; and the factory's own address derivation must match the local one the
 * wallets use — a mismatch means every client computes an address the factory never deploys to.
 */
export async function validateFactoryOnChain(
  client: FactoryChainReader,
  factory: Address,
): Promise<void> {
  const chainId = await client.getChainId()
  if (chainId !== L1_CHAIN_ID.MAINNET) {
    throw new Error(`L1 RPC serves chain ${chainId}, refusing — the factory resolver is mainnet-only`)
  }
  if (!(await client.getCode({ address: factory }))) {
    throw new Error(`factory ${factory} reports no code`)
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
 * The previous document's live factory: `versions[current].contracts.accountFactory.address`.
 * Absent slots return null (the adopt leg is the remedy); a document too malformed to answer
 * fails closed — a shape error must never silently route to another leg.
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

  if (previous) {
    await validateFactoryOnChain(client, previous.address as Address)
    return {
      address: previous.address as Address,
      leg: "previous-profile",
      network: "mainnet",
      profileId: inputs.profileId,
      versionId: previous.versionId,
    }
  }

  if (adoptAddress) {
    assertWellFormed(adoptAddress, "adopt input")
    await validateFactoryOnChain(client, adoptAddress)
    return { address: adoptAddress, leg: "adopt", network: "mainnet", profileId: inputs.profileId }
  }

  throw new Error(
    "no mainnet factory source: the previous profile carries none and no adopt input was given. " +
      "Adopt an existing factory by address, or — for a genuinely new one — run " +
      `'deployctl factory provision' armed with "${FACTORY_ARM_PHRASE}" ` +
      "(a new factory forces a CLAIM_FPC_SALT bump), then adopt what it reports",
  )
}

/**
 * Consumer-side read of the persisted resolution — the deploy never re-decides what the gate
 * resolved. Fail-closed: when the consumer knows an identity (commit, run, profile), the file
 * must carry a MATCHING one — a file that omits it is a foreign or hand-written file, not a pass.
 */
export function readFactoryResolution(
  raw: string,
  expected: { sourceCommit?: string; runId?: string; profileId?: string },
): FactoryResolution {
  const parsed = JSON.parse(raw) as Partial<FactoryResolution>
  if (parsed.network !== "mainnet" || typeof parsed.address !== "string") {
    throw new Error("factory resolution file is malformed")
  }
  if (parsed.leg !== "previous-profile" && parsed.leg !== "adopt") {
    throw new Error(`factory resolution carries an unknown leg (${String(parsed.leg)})`)
  }
  assertWellFormed(parsed.address, "resolved factory")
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

export interface ProvisionChainReader extends FactoryChainReader {
  getBalance(args: { address: Address }): Promise<bigint>
  getTransactionCount(args: { address: Address; blockTag: "pending" }): Promise<number>
  estimateGas(args: { account: Address; data: Hex }): Promise<bigint>
  waitForTransactionReceipt(args: {
    hash: Hex
  }): Promise<{ contractAddress?: Address | null | undefined }>
  getBlockNumber(): Promise<bigint>
}

export interface ProvisionInputs {
  client: ProvisionChainReader
  wallet: FactoryChainWriter
  deployer: { address: Address }
  /** true = report chain/funding/nonce/predictions/gas and stop; nothing broadcasts. */
  dryRun: boolean
  report?: (key: string, value: string | number | bigint) => void
}

/**
 * Provision-only fresh deploy. The address is a pure function of (deployer, pending nonce), so it
 * is predicted and logged BEFORE submission and the tx hash immediately AFTER — a receipt-RPC or
 * validation failure must never leave an unidentified live factory. Never proceeds into ClaimFPC:
 * adoption is a separate run.
 */
export async function provisionMainnetFactory(inputs: ProvisionInputs): Promise<Address | null> {
  const { client, wallet, deployer, dryRun } = inputs
  const report = inputs.report ?? ((key, value) => console.log(`${key}=${value}`))

  const chainId = await client.getChainId()
  if (chainId !== L1_CHAIN_ID.MAINNET) {
    throw new Error(`L1 RPC serves chain ${chainId}, refusing — factory provisioning is mainnet-only`)
  }

  report("deployer", deployer.address)
  report("balance", `${formatEther(await client.getBalance({ address: deployer.address }))} ETH`)

  // `pending` matches the nonce the wallet sends with; against a deployer with an in-flight tx,
  // `latest` names a different address — the opposite of recovery.
  const nonce = await client.getTransactionCount({ address: deployer.address, blockTag: "pending" })
  report("deployerNonce", nonce)

  // Predictions hold only while the nonce does; logged pre-broadcast so a mid-flight failure
  // still names the contract that landed.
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

  await validateFactoryOnChain(client, factory)
  report("verified", "ok")
  return factory
}
