/**
 * TEST ONLY (branch test/transfer-check-android, never merged). Gives the Android app the check
 * bundle of experiments/transfer-check after each PXE sync, as its demo.sandbox.ts exports it: the
 * PXE's own tagging secrets, recorded as it syncs, and for each secret with a log the next 20
 * siloed tags past its highest used index. The background job's transfer-check mode reads it.
 *
 * The bundle also holds the bell's transfer copy and each contact's tag by address, so the job's
 * notification reads as the bell's does. A contact's tag is one the transfer scanner checked in the
 * registry before it saved the contact.
 */

import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { SiloedTag, type AppTaggingSecret, type PreTag } from "@aztec-labs/stdlib/logs"
import { bestEffort } from "@obsidion/core/errors"
import { OxideTokenContract, type ObsidionAccount, type ObsidionWallet } from "@obsidion/sdk"
import copy from "@obsidion/wallet-features/notifications/notifications.copy"

/** Tags past each secret's highest used index: a sender's next 20 payments. */
const N = 20
/** No tag computed for this long after one: the sync ended. */
const QUIET_MS = 5_000
/** The node's most tags a call (MAX_RPC_LEN). */
const BATCH = 100

interface Probe {
  preTag: PreTag
  tag: SiloedTag
}

export interface TransferCheckDeps {
  account: ObsidionAccount
  token: AztecAddress
  node: ObsidionWallet["node"]
  nodeUrl: string
  nodeApiKey?: string
  symbol: string
  decimals: number
  /** The account's contacts, read at each export. */
  contacts: () => Promise<readonly { address: string; tag?: string }[]>
}

const compute = SiloedTag.compute.bind(SiloedTag)

/** Exports the bundle of the account just opened after each sync, on Android only. */
export function exportTransferChecks(deps: TransferCheckDeps): void {
  if (typeof window === "undefined" || !("zkmEngineAndroid" in window)) return
  const handler = window.webkit?.messageHandlers?.zkmEngine
  if (!handler) return
  const secrets = new Map<string, { secret: AppTaggingSecret; highest: number }>()
  let pending = new Map<string, Probe>()
  let quiet: ReturnType<typeof setTimeout> | undefined

  const exportBundle = async () => {
    const probes = [...pending.values()]
    pending = new Map()
    for (let i = 0; i < probes.length; i += BATCH) {
      const batch = probes.slice(i, i + BATCH)
      const logs = await deps.node.getPrivateLogsByTags({ tags: batch.map((p) => p.tag) })
      batch.forEach(({ preTag }, j) => {
        const key = preTag.extendedSecret.toString()
        const entry = secrets.get(key) ?? { secret: preTag.extendedSecret, highest: -1 }
        if (logs[j]!.length > 0) entry.highest = Math.max(entry.highest, preTag.index)
        secrets.set(key, entry)
      })
    }
    const tags = []
    for (const { secret, highest } of secrets.values()) {
      if (highest < 0) continue
      for (let index = highest + 1; index <= highest + N; index++) {
        const tag = await compute({ extendedSecret: secret, index })
        tags.push({ tag: tag.toString(), index, kind: secret.kind })
      }
    }
    const secret = await deps.account.getEncryptionSecret()
    const book = (await bestEffort("unknown", deps.contacts())) ?? []
    const bundle = {
      nodeUrl: deps.nodeUrl,
      ...(deps.nodeApiKey && { nodeApiKey: deps.nodeApiKey }),
      tokenAddress: deps.token.toString(),
      recipient: deps.account.getAddress().toString(),
      addressSecret: `0x${secret.toBigInt().toString(16).padStart(64, "0")}`,
      transferEventSelector: OxideTokenContract.events.Transfer.eventSelector.toString(),
      symbol: deps.symbol,
      decimals: deps.decimals,
      // The check reads blocks from here, so it finds the handshakes announced since this sync.
      fromBlock: Number(await deps.node.getBlockNumber()),
      tags,
      names: Object.fromEntries(
        book.flatMap((c) => (c.tag ? [[c.address.toLowerCase(), c.tag]] : [])),
      ),
      notice: { title: copy.receive.title, description: copy.receive.description },
    }
    await handler.postMessage({ kind: "transferCheckBundle", body: JSON.stringify(bundle) })
  }

  // ponytail: wraps stdlib, as the demo does, so the bundle holds exactly the PXE's secrets. The
  // account opened last replaces the wrapper.
  SiloedTag.compute = async (preTag) => {
    const tag = await compute(preTag)
    if (preTag.extendedSecret.app.equals(deps.token)) {
      pending.set(tag.toString(), { preTag, tag })
      clearTimeout(quiet)
      quiet = setTimeout(() => void bestEffort("unknown", exportBundle()), QUIET_MS)
    }
    return tag
  }
}
