/**
 * What the chain says about one escrow, from its payment link alone.
 *
 *   pnpm sandbox:inspect <paylink-url>
 *
 * Prints one JSON line: the escrow address the link reconstructs, whether its deposit is on chain
 * (the initialization nullifier), whether it has been claimed (the note nullifier), the deposit
 * tx's receipt, and the escrow note itself (amount, token, window) synced into a throwaway PXE.
 * Read-only. The browser spec asserts on this output.
 */

import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { Fr } from "@aztec/aztec.js/fields"
import { computeSiloedPrivateInitializationNullifier } from "@aztec/stdlib/hash"
import { MerkleTreeId } from "@aztec/stdlib/trees"
import { TxHash } from "@aztec/stdlib/tx"
import {
  fetchConfigProfile,
  resolveVersion,
  toContractServiceConfig,
} from "@obsidion/config-client"

/** The profile this sandbox code is written against; another profile's addresses would be paid on. */
function assertSandboxProfile<T extends { profileId: string; network: string }>(profile: T): T {
  if (profile.profileId !== "sandbox" || profile.network !== "sandbox") {
    throw new Error(
      `expected the sandbox profile, got "${profile.profileId}" on ${profile.network}`,
    )
  }
  return profile
}
import { Network, tokenDecimalsForNetwork } from "@obsidion/core/constants"

import { applySandboxEnv } from "./sandbox/env.js"

applySandboxEnv()

export interface EscrowInspection {
  escrowAddress: string
  /** The deposit's initialization nullifier is in the tree: the escrow exists and holds its note. */
  initialized: boolean
  /** The note's nullifier is in the tree: the payee took the money (or the payer took it back). */
  claimed: boolean
  deposit: { txHash: string; status: string | null }
  /** The sandbox token's decimals, so a caller can scale a human total to `note.amount`. */
  tokenDecimals: number
  note: {
    amount: string
    tokenAddress: string
    claimableFrom: number
    claimableUntil: number
    status: string
    hash: string
    oidcKeyRegistry: string
  } | null
  noteError: string | null
}

async function main(): Promise<void> {
  const url = process.argv[2]
  if (!url) throw new Error("usage: inspectEscrow.ts <paylink-url>")

  const {
    ContractService,
    DEFAULT_CONTRACTS,
    NodeContractServiceStorage,
    PaylinkService,
    TokenService,
    createNode,
  } = await import("@obsidion/sdk")
  const { ObsidionWalletBackend } = await import("@obsidion/sdk/backend")

  const profile = assertSandboxProfile(
    await fetchConfigProfile(process.env.INVOICE_SCANNER_CONFIG_PROFILE_URL!),
  )
  const { version } = resolveVersion(profile)
  const node = createNode(version.nodeUrl)
  const scratch = mkdtempSync(join(tmpdir(), "invoice-scanner-inspect-"))
  const wallet = await ObsidionWalletBackend.create(node, {
    proverEnabled: false,
    dataDirectory: scratch,
  })
  try {
    ContractService.resetInstance()
    const contractService = ContractService.getInstance(
      new NodeContractServiceStorage(Network.SANDBOX),
      wallet.node,
      wallet.pxe,
      Network.SANDBOX,
      { source: "profile", config: toContractServiceConfig(profile) },
    )
    // Any local account: `sync_note` simulates from one, and nothing here is sent.
    const { account } = await wallet.createAdminAccount(
      Fr.random(),
      Fr.ZERO,
      undefined,
      undefined,
      true,
    )
    const tokenService = await TokenService.create(wallet, account)
    const paylink = new PaylinkService(wallet, account, tokenService, contractService)

    const params = await PaylinkService.parsePaylinkUrl(url)
    const flavor = params.paylinkType as (typeof DEFAULT_CONTRACTS)[keyof typeof DEFAULT_CONTRACTS]
    const address = await paylink.getContractAddress(
      flavor,
      params.initHash,
      params.secret,
      params.taggingPublicKey,
    )
    const initNullifier = await computeSiloedPrivateInitializationNullifier(
      address,
      params.initHash,
    )
    const [initLeaf] = await node.findLeavesIndexes("latest", MerkleTreeId.NULLIFIER_TREE, [
      initNullifier,
    ])
    const claimed = await paylink.isPaylinkClaimed(
      flavor,
      params.initHash,
      params.secret,
      params.taggingPublicKey,
    )
    const depositTxHash = params.txHash
    if (!depositTxHash) throw new Error("the paylink carries no deposit tx hash to inspect")
    const receipt = await node.getTxReceipt(TxHash.fromString(depositTxHash))

    const inspection: EscrowInspection = {
      escrowAddress: address.toString(),
      initialized: initLeaf?.data !== undefined,
      claimed,
      deposit: { txHash: depositTxHash, status: receipt?.status ?? null },
      tokenDecimals: tokenDecimalsForNetwork(Network.SANDBOX),
      note: null,
      noteError: null,
    }
    try {
      const view = await paylink.sync_note(
        flavor,
        params.secret,
        params.initHash,
        params.taggingPublicKey,
        account,
      )
      inspection.note = {
        amount: view.amount.toString(),
        tokenAddress: view.tokenAddress.toString(),
        claimableFrom: view.claimableFrom,
        claimableUntil: view.claimableUntil,
        status: view.status,
        hash: view.hash.toString(),
        oidcKeyRegistry: view.oidc_key_registry.toString(),
      }
    } catch (err) {
      inspection.noteError = err instanceof Error ? err.message : String(err)
    }
    console.log("ESCROW: " + JSON.stringify(inspection))
  } finally {
    await wallet.pxe.stop()
    rmSync(scratch, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error)
  process.exit(1)
})
