import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { loadOrCreateIdentity } from "../identity.ts"
import { getOrCreateWallet } from "../aztec.ts"

export interface ClaimDepositOptions {
  tag: string
  /** leafIndex from the funder's DEPOSIT_PARAMS line. */
  leafIndex: string
  /** Atomic amount from DEPOSIT_PARAMS. */
  amount: string
  /** messageSecret from DEPOSIT_PARAMS. */
  messageSecret: string
  config: ResolvedConfig
}

/**
 * Record a portal deposit into the bot's PXE (`store_unclaimed_deposit` sim —
 * free, no tx). Pairs with `pnpm sandbox:fund-asserted <botL2> <amountWei>` in
 * packages/backend: paste that script's DEPOSIT_PARAMS here; the bot's next
 * transfer claims the deposit lazily in-tx.
 */
export async function runClaimDeposit(opts: ClaimDepositOptions): Promise<void> {
  const identity = await loadOrCreateIdentity({
    tag: opts.tag,
    network: opts.config.network,
    fresh: false,
    home: opts.config.home,
  })
  const wallet = await getOrCreateWallet({
    identity,
    nodeUrl: opts.config.aztecNodeUrl,
    network: opts.config.network,
    addressRegistryUrl: opts.config.addressRegistryUrl,
    l1RpcUrl: opts.config.l1RpcUrl,
    oxideManifestUrl: opts.config.oxideManifestUrl,
    oxideManifestVersion: opts.config.oxideManifestVersion,
  })
  await wallet.tokenService.claimSweptDeposit({
    inboxIndex: BigInt(opts.leafIndex),
    amount: BigInt(opts.amount),
    recipient: AztecAddress.fromStringUnsafe(wallet.l2Address),
    sharedSecretSalt: Fr.fromString(opts.messageSecret),
  })
  log.raw({
    kind: "deposit-stored",
    leafIndex: opts.leafIndex,
    amount: opts.amount,
    note: "claims lazily on the next transfer; balance reflects it after that tx",
  })
}
