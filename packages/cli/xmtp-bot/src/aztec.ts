/**
 * Node-side Aztec sandbox wallet bootstrap.
 *
 * Mirrors the bootstrap pattern from `packages/backend/bridge-relayer/src/createRelayerBackend.ts`:
 * stock `ObsidionWalletBackend` with an in-process PXE (`@aztec/pxe/server`),
 * Aztec Labs default `SponsoredFPC` for fees on sandbox, and a single
 * deterministic Schnorr admin account derived from the CLI's Aztec secret.
 *
 * Token transfers go through the standard `@aztec/noir-contracts.js/Token`
 * surface — `transfer_in_private(from, to, amount, 0)` — and return the L2
 * tx hash that's used as `noteHash` in the XMTP metadata payload.
 */

import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import { getSponsoredFPCInstance, getSponsoredFeePaymentMethod } from "@obsidion/sdk"
import type { Identity } from "./identity.ts"
import { updatePersistedIdentity } from "./identity.ts"
import { log } from "./log.ts"

export interface AztecWallet {
  /** L2 address of the CLI account on the sandbox. */
  l2Address: string
  /**
   * Perform a private tag-to-tag token transfer. Returns the L2 transaction
   * hash so the caller can populate `noteHash` in the XMTP metadata payload.
   *
   * Strict: throws if the transfer doesn't land. Caller treats a successful
   * return as license to send the matching XMTP metadata.
   */
  transferToTag(args: {
    recipientL2Address: string
    tokenAddress: string
    amountAtomic: bigint
  }): Promise<{ txHash: string }>
}

export interface GetOrCreateWalletOptions {
  identity: Identity
  nodeUrl: string
}

export async function getOrCreateWallet(opts: GetOrCreateWalletOptions): Promise<AztecWallet> {
  const { identity, nodeUrl } = opts

  log.info("connecting to Aztec node", { nodeUrl })
  const aztecNode = createAztecNodeClient(nodeUrl)

  // proverEnabled: false on sandbox matches the relayer pattern — full ZK
  // proving locally would slow tests to the point of uselessness.
  const backend = await ObsidionWalletBackend.create(aztecNode, { proverEnabled: false })
  log.info("PXE created (prover disabled)")

  // Aztec Labs' default SponsoredFPC pays for the deploy + transfer txs on
  // sandbox. createRelayerBackend uses the same path when no custom
  // `sponsoredFpcAddress` is configured.
  const sponsoredFPCInstance = await getSponsoredFPCInstance()
  await backend.pxe.registerContract({
    instance: sponsoredFPCInstance,
    artifact: SponsoredFPCContractArtifact,
  })
  const sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(backend.pxe)

  // Deterministic salt = Fr.ONE matches the relayer; same secret → same L2
  // address across runs, which lets the persisted `l2Address` field stay valid
  // and lets the phone resolve the bot's tag to the same recipient every time.
  const salt = Fr.ONE
  const { account } = await backend.createAdminAccount(
    identity.secretFr,
    salt,
    undefined,
    sponsoredFeePaymentMethod,
  )
  const l2Address = account.getAddress().toString()
  log.info("admin account ready", { l2Address })

  if (identity.persisted.l2Address !== l2Address) {
    updatePersistedIdentity(identity, { l2Address })
  }

  return {
    l2Address,
    async transferToTag(args) {
      const tokenContract = await TokenContract.at(
        AztecAddress.fromString(args.tokenAddress),
        backend,
      )

      log.info("submitting transfer_in_private", {
        from: l2Address,
        to: args.recipientL2Address,
        token: args.tokenAddress,
        amountAtomic: args.amountAtomic.toString(),
      })

      const tx = await tokenContract.methods
        .transfer_in_private(
          account.getAddress(),
          AztecAddress.fromString(args.recipientL2Address),
          args.amountAtomic,
          0,
        )
        .send({
          from: account.getAddress(),
          fee: { paymentMethod: sponsoredFeePaymentMethod },
        })

      if (!tx.receipt.txHash) {
        throw new Error("transfer_in_private receipt missing txHash")
      }
      const txHash = tx.receipt.txHash.toString()
      log.info("transfer landed", {
        txHash,
        status: tx.receipt.status,
        blockNumber: tx.receipt.blockNumber,
      })
      return { txHash }
    },
  }
}

export interface EnsureFundedOptions {
  wallet: AztecWallet
  tokenAddress: string
  minAmountAtomic: bigint
}

/**
 * Funding bootstrap is intentionally not yet implemented — see the plan's
 * Unit 6 deferred questions. For now the operator is responsible for funding
 * the CLI's account (e.g., via the wallet's faucet flow targeting the L2
 * address logged on first `register`). We surface a clear hint instead of
 * silently sending a transfer that's guaranteed to fail.
 */
export async function ensureFunded(opts: EnsureFundedOptions): Promise<void> {
  log.warn(
    "ensureFunded: balance check not yet implemented — assuming the operator has funded the CLI's L2 address. " +
      "If transfer_in_private fails with INSUFFICIENT_BALANCE, faucet the address from the mobile wallet.",
    { tokenAddress: opts.tokenAddress, minAmountAtomic: opts.minAmountAtomic.toString() },
  )
}
