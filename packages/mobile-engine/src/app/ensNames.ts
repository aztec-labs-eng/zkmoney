// The ENS primary names of the Ethereum wallets the account's activity names.
import {
  liveStore,
  type EnsNames,
  type QueryEntry,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import { isAddress, type Address } from "viem"

/** A wallet's ENS primary name, by its lowercase address. */
export type WalletNames = Readonly<Record<string, string>>

const sameNames = (a: WalletNames, b: WalletNames) => {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k])
}

/**
 * The ENS primary name of each wallet `wallets` lists, once read. A wallet with none, or whose read
 * failed, is left out. It reads only while something listens, as the web's address label reads a
 * name only while it shows.
 */
export function walletNames(
  wallets: ReadonlyStore<readonly string[]>,
  names: EnsNames,
): ReadonlyStore<WalletNames> {
  return liveStore<WalletNames>(
    {},
    {
      whileSubscribed(set) {
        const followed = new Map<string, { entry: QueryEntry<string | null>; off: () => void }>()
        let shown: WalletNames = {}
        const publish = () => {
          const next: Record<string, string> = {}
          for (const [address, { entry }] of followed) {
            const state = entry.get()
            if (state.status === "ready" && state.value) next[address] = state.value
          }
          if (sameNames(shown, next)) return
          shown = next
          set(next)
        }
        const follow = () => {
          const wanted = new Set(
            wallets
              .get()
              .filter((a) => isAddress(a, { strict: false }))
              .map((a) => a.toLowerCase()),
          )
          for (const [address, { off }] of followed) {
            if (wanted.has(address)) continue
            off()
            followed.delete(address)
          }
          for (const address of wanted) {
            if (followed.has(address)) continue
            const entry = names(address as Address)
            followed.set(address, { entry, off: entry.subscribe(publish) })
          }
          publish()
        }
        const off = wallets.subscribe(follow)
        follow()
        return () => {
          off()
          for (const { off: stop } of followed.values()) stop()
          followed.clear()
          // The next subscriber starts from no names, as `shown` does.
          set({})
        }
      },
    },
  )
}
