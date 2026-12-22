import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { createContacts } from "@obsidion/front-core/headless"
import { loadOrCreateIdentity } from "../identity.ts"
import { getOrCreateWallet } from "../aztec.ts"
import { resolveRecipient } from "../contacts.ts"
import { botStorage } from "../pipeline/fileStorage.ts"
import { makeResolveTag } from "../pipeline/mount.ts"

export interface SendPaymentOptions {
  tag: string
  recipient: string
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
    contacts: createContacts({ db: storage.db, now: Date.now }),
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
    snapshot: opts.config.snapshot,
    oxidePointer: opts.config.oxidePointer,
    l1RpcUrl: opts.config.l1RpcUrl,
  })

  log.info("performing tag-to-tag transfer", {
    from: identity.persisted.tag,
    to: opts.recipient,
    toL2Address: recipient.l2Address,
    amount: opts.amount,
    token: wallet.defaultTokenAddress,
  })
  const { txHash, amountAtomic } = await wallet.transferToTag({
    recipientL2Address: recipient.l2Address,
    amount: opts.amount,
    senderTag: identity.persisted.tag,
    memo: opts.note,
  })
  log.info("transfer confirmed", { txHash, amountAtomic: amountAtomic.toString() })
}
