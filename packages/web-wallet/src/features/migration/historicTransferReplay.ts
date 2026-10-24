/**
 * Once per page, account and retired network: the account's transfers on a retired rollup, read
 * through the source generation session the probe opened, replayed into this rollup's transaction
 * store. The retired deployment's token is the wallet token. The writes hold the session lock, so no
 * account switch lands between them; a failed pass leaves no marker, so the next boot tries again.
 */
import { DEFAULT_DECIMALS, WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import type { OxideEnvTuple, SourceGenerationSession } from "@obsidion/core/types"
import {
  ContactStorage,
  createTagForwardResolver,
  replayHistoricTransfers,
  TransactionStorage,
} from "@obsidion/front-core"
import { getActiveStorageId, withSessionLock } from "../../platform/storage/activeStorage"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { createContactsByL2 } from "../../platform/xmtp/adapters"
import { resolveTagForCommit } from "../contacts/registryResolution"
import { loadWalletIdentity } from "../identity/walletIdentity"

const replays = new Map<string, Promise<boolean | null>>()

export function replayHistoricTransfersOnce(
  session: SourceGenerationSession,
  tuple: OxideEnvTuple,
): Promise<boolean | null> {
  const storageId = getActiveStorageId()
  const identity = loadWalletIdentity()
  if (!storageId || !identity) return Promise.resolve(null)
  const key = `${session.rollupAddress}\n${tuple.l2Token}\n${storageId}`
  let run = replays.get(key)
  if (!run) {
    run = replayHistoricTransfers({
      storage: webStorage,
      transactionStore: TransactionStorage.get(webStorage),
      tags: createTagForwardResolver(resolveTagForCommit),
      contacts: createContactsByL2(ContactStorage.get()),
      token: { address: tuple.l2Token, symbol: WALLET_TOKEN_SYMBOL, decimals: DEFAULT_DECIMALS },
      networkId: session.rollupAddress,
      context: { accountAddress: session.address, accountTag: identity.handle ?? session.address },
      transfers: () => session.transfers({ tuple }),
      holdSession: (writes) =>
        withSessionLock(async () => {
          if (getActiveStorageId() !== storageId) {
            throw new Error("the account changed during the history replay")
          }
          return writes()
        }),
    })
    replays.set(key, run)
    run.catch(() => {
      if (replays.get(key) === run) replays.delete(key)
    })
  }
  return run
}
