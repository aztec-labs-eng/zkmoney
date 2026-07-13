/**
 * transfer-paymaster-ownership — operator tool: move OxidePaymaster ownership off the deployer onto
 * a gated key (R11), the step that must land BEFORE funding.
 *
 * `OxidePaymaster` is `Ownable2Step` and the deployer owns it at construction. The owner can
 * `withdrawTo` the full EntryPoint deposit, so the routine deploy key must never own a funded
 * paymaster — `fund-operator` fails closed until `owner()` is the gated key. Ownership moves in a
 * transfer→accept pair:
 *   1. transferOwnership(gated)  — signed by the current owner (deployer)     → pendingOwner = gated
 *   2. acceptOwnership()         — signed by the gated owner (its own key)    → owner = gated
 *
 * Idempotent and resumable: a re-run when `owner()` is already the gated key is a no-op, and a run
 * that finds the transfer already initiated (pendingOwner == gated) only sends the accept. When the
 * gated owner is an external multisig (no key material here), step 1 is sent and the accept is left
 * for the Safe UI.
 *
 * Config comes from account-service/.env:
 *   OXIDE_ACCOUNT_L1_RPC_URL, OXIDE_ACCOUNT_CHAIN_ID, OXIDE_ACCOUNT_PAYMASTER
 *   OXIDE_ACCOUNT_DEPLOYER_KMS_KEY_ARN         | _PRIVATE_KEY  — current owner; signs transferOwnership
 *   OXIDE_ACCOUNT_PAYMASTER_OWNER_KMS_KEY_ARN  | _PRIVATE_KEY  — gated owner; signs acceptOwnership
 *   OXIDE_ACCOUNT_PAYMASTER_OWNER_MULTISIG_ADDRESS            — alternative gated owner (Safe); accept off-script
 *
 *   tsx scripts/transfer-paymaster-ownership.ts [--execute]
 *     default is report-only. --execute performs the transfer→accept toward the gated owner.
 */

import { dirname, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { config as loadEnv } from "dotenv"
import {
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  createWalletClient,
  getAddress,
  http,
  isAddress,
} from "viem"
import { OxidePaymasterAbi } from "@oxide/l1-contracts"

import { chainFor, createL1PublicClient } from "../src/clients.js"
import { OperatorSigner } from "../src/signers/OperatorSigner.js"

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
loadEnv({ path: resolve(SCRIPT_DIR, "../.env") })

const eq = (a: Address, b: Address): boolean => a.toLowerCase() === b.toLowerCase()
const ZERO = "0x0000000000000000000000000000000000000000" as Address

export interface OwnershipState {
  owner: Address
  pendingOwner: Address
}

export async function readOwnership(
  publicClient: PublicClient,
  paymaster: Address,
): Promise<OwnershipState> {
  const read = (functionName: string) =>
    publicClient.readContract({ address: paymaster, abi: OxidePaymasterAbi, functionName } as any)
  const [owner, pendingOwner] = (await Promise.all([read("owner"), read("pendingOwner")])) as [
    Address,
    Address,
  ]
  return { owner, pendingOwner }
}

export interface TransferInputs {
  publicClient: PublicClient
  paymaster: Address
  /** The current owner the paymaster is expected to hold (the deployer). */
  deployer: Address
  /** The transfer target — the gated owner (a KMS EOA or a multisig). */
  gated: Address
  execute: boolean
  /** Signs transferOwnership — the current owner (required to execute step 1). */
  currentOwnerWallet?: WalletClient
  /** Signs acceptOwnership — the gated owner (absent for a multisig; the Safe accepts off-script). */
  gatedWallet?: WalletClient
}

export interface TransferReport {
  state: OwnershipState
  actions: string[]
  /** owner() == gated. */
  done: boolean
  /** transferOwnership landed but the accept is left to a multisig. */
  awaitingMultisigAccept: boolean
}

/**
 * Drive ownership to the gated key. Fails closed on an unexpected current owner (neither the deployer
 * nor already the gated key, and no pending transfer to the gated key) rather than sending blindly.
 */
export async function transferPaymasterOwnership(input: TransferInputs): Promise<TransferReport> {
  const { publicClient, paymaster, deployer, gated } = input
  const actions: string[] = []
  let state = await readOwnership(publicClient, paymaster)

  if (eq(state.owner, gated)) return { state, actions, done: true, awaitingMultisigAccept: false }
  if (!input.execute) return { state, actions, done: false, awaitingMultisigAccept: false }

  const transferInitiated = eq(state.pendingOwner, gated)
  if (!eq(state.owner, deployer) && !transferInitiated) {
    throw new Error(
      `unexpected paymaster owner ${state.owner}: expected the deployer ${deployer} or an in-flight ` +
        `transfer to the gated owner ${gated} — refusing to send transferOwnership blindly`,
    )
  }

  // Step 1 — transferOwnership(gated), signed by the current owner. Skipped if already pending.
  if (!transferInitiated) {
    if (!input.currentOwnerWallet)
      throw new Error("current-owner wallet required to --execute transferOwnership")
    const hash = await input.currentOwnerWallet.writeContract({
      address: paymaster,
      abi: OxidePaymasterAbi,
      functionName: "transferOwnership",
      args: [gated],
    } as any)
    await publicClient.waitForTransactionReceipt({ hash })
    actions.push(`transferOwnership(${gated}) (${hash})`)
    state = await readOwnership(publicClient, paymaster)
    if (!eq(state.pendingOwner, gated))
      throw new Error(`transferOwnership mined but pendingOwner is ${state.pendingOwner}, not ${gated}`)
  }

  // Step 2 — acceptOwnership(), signed by the gated owner. A multisig accepts via its own UI.
  if (!input.gatedWallet) {
    return { state, actions, done: false, awaitingMultisigAccept: true }
  }
  const acceptHash = await input.gatedWallet.writeContract({
    address: paymaster,
    abi: OxidePaymasterAbi,
    functionName: "acceptOwnership",
  } as any)
  await publicClient.waitForTransactionReceipt({ hash: acceptHash })
  actions.push(`acceptOwnership() (${acceptHash})`)

  state = await readOwnership(publicClient, paymaster)
  if (!eq(state.owner, gated) || state.pendingOwner !== ZERO)
    throw new Error(
      `transfer did not settle: owner=${state.owner}, pendingOwner=${state.pendingOwner}, expected owner=${gated}`,
    )
  return { state, actions, done: true, awaitingMultisigAccept: false }
}

// ─── env / cli wiring (main only) ─────────────────────────────────────────────────────────────

function reqEnv(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`${name} is required (set it in account-service/.env)`)
  return v
}

function optionalKey(name: string): Hex | undefined {
  const v = process.env[name]
  if (!v) return undefined
  if (!/^0x[0-9a-fA-F]{64}$/.test(v))
    throw new Error(`${name} must be a 0x-prefixed 32-byte private key`)
  return v as Hex
}

async function main() {
  const execute = process.argv.includes("--execute")
  const rpcUrl = reqEnv("OXIDE_ACCOUNT_L1_RPC_URL")
  const chainId = BigInt(process.env.OXIDE_ACCOUNT_CHAIN_ID ?? "11155111")
  const paymaster = getAddress(reqEnv("OXIDE_ACCOUNT_PAYMASTER"))
  const publicClient = createL1PublicClient(rpcUrl, chainId)
  const chain = chainFor(chainId)

  const deployerSigner = await OperatorSigner.fromKeyMaterial({
    label: "deployer",
    kmsKeyArn: process.env.OXIDE_ACCOUNT_DEPLOYER_KMS_KEY_ARN,
    privateKey: optionalKey("OXIDE_ACCOUNT_DEPLOYER_PRIVATE_KEY"),
  })

  // The gated owner is either a KMS/raw key we sign the accept with, or an external multisig address
  // (accepted from its own UI). The multisig address form carries no key material.
  const multisig = process.env.OXIDE_ACCOUNT_PAYMASTER_OWNER_MULTISIG_ADDRESS
  let gated: Address
  let gatedWallet: WalletClient | undefined
  if (multisig) {
    if (!isAddress(multisig)) throw new Error("OXIDE_ACCOUNT_PAYMASTER_OWNER_MULTISIG_ADDRESS is not an address")
    gated = getAddress(multisig)
  } else {
    const gatedSigner = await OperatorSigner.fromKeyMaterial({
      label: "owner",
      kmsKeyArn: process.env.OXIDE_ACCOUNT_PAYMASTER_OWNER_KMS_KEY_ARN,
      privateKey: optionalKey("OXIDE_ACCOUNT_PAYMASTER_OWNER_PRIVATE_KEY"),
    })
    gated = gatedSigner.address
    if (execute)
      gatedWallet = createWalletClient({ account: gatedSigner.localAccount, chain, transport: http(rpcUrl) })
  }

  const currentOwnerWallet = execute
    ? createWalletClient({ account: deployerSigner.localAccount, chain, transport: http(rpcUrl) })
    : undefined

  const report = await transferPaymasterOwnership({
    publicClient,
    paymaster,
    deployer: deployerSigner.address,
    gated,
    execute,
    currentOwnerWallet,
    gatedWallet,
  })

  console.log(`paymaster       ${paymaster}`)
  console.log(`deployer        ${deployerSigner.address}`)
  console.log(`gated owner     ${gated}${multisig ? "  (multisig)" : ""}`)
  console.log(`owner           ${report.state.owner}`)
  console.log(`pendingOwner    ${report.state.pendingOwner}`)

  if (report.done) {
    console.log(report.actions.length ? `\ntransferred:\n  - ${report.actions.join("\n  - ")}` : "\nAlready owned by the gated key — nothing to do.")
    return
  }
  if (!execute) {
    console.log("\n[report] read-only — pass --execute to transfer ownership to the gated key.")
    return
  }
  if (report.awaitingMultisigAccept) {
    console.log(`\ntransfer initiated:\n  - ${report.actions.join("\n  - ")}`)
    console.log(`\nAccept ownership from the multisig ${gated} (acceptOwnership() on ${paymaster}).`)
    return
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((err) => {
    console.error(`\ntransfer-paymaster-ownership failed: ${err?.message ?? err}`)
    process.exit(1)
  })
}
