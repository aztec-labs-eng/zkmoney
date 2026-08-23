import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { ContactStorage } from "@obsidion/front-core/dist/core/storages/ContactStorage.js"
import { loadOrCreateIdentity } from "../identity.ts"
import { getOrCreateWallet } from "../aztec.ts"
import { resolveRecipient } from "../contacts.ts"
import { botStorage } from "../pipeline/fileStorage.ts"
import { makeResolveTag } from "../pipeline/mount.ts"

export interface SendPaymentOptions {
  tag: string
  recipient: string
  /** Human-readable amount, e.g. "10" for 10 DAI. Decimals OK. */
  amount: string
  note?: string
  config: ResolvedConfig
}

export async function runSendPayment(opts: SendPaymentOptions): Promise<void> {
  if (!/^\d+(\.\d+)?$/.test(opts.amount) || Number(opts.amount) <= 0) {
    throw new Error(`amount must be a positive number, got "${opts.amount}"`)
  }

  const storage = botStorage(opts.config, opts.tag)
  const recipient = await resolveRecipient({
    recipient: opts.recipient,
    contacts: ContactStorage.get(storage),
    storage,
    resolveTag: makeResolveTag(opts.config),
  })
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

  // NOTE: the previous `ensureFunded({ wallet, amount })` call has been
  // removed (the legacy bridge faucet drip is gone); the wallet must
  // be pre-funded via the L1-deposit flow or an out-of-band step before
  // calling `transferToTag`. This is a known regression for the xmtp-bot
  // test/dev path; a follow-up PR will add a relayer-mint-driven seeding
  // helper.

  log.info("performing tag-to-tag transfer", {
    from: identity.persisted.tag,
    to: opts.recipient,
    toL2Address: recipient.l2Address,
    amount: opts.amount,
    token: wallet.defaultTokenAddress,
  })
  // The sender tag rides the on-chain `Transfer.meta`; the recipient's chain scan
  // discovers the event by PXE sync and attributes it via the registry.
  const { txHash, amountAtomic } = await wallet.transferToTag({
    recipientL2Address: recipient.l2Address,
    amount: opts.amount,
    senderTag: identity.persisted.tag,
    memo: opts.note,
  })
  log.info("transfer confirmed", { txHash, amountAtomic: amountAtomic.toString() })
}
