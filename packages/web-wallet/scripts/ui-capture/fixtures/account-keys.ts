import { WalletError, type Service } from "@obsidion/front-core"
import * as actual from "@obsidion/wallet-features/flows/backupPasskey/accountKeys"
import type { Hex } from "viem"
import { backupFixture, keyPubkey, sessionPubkeyHex, type FixtureKey } from "./backup-passkey"
export * from "@obsidion/wallet-features/flows/backupPasskey/accountKeys"

// The backup fixture answers every read the key list makes, so nothing uses these values.
const unread = new Proxy(
  {},
  {
    get: (_target, key) => {
      if (key === "then") return undefined
      throw new WalletError("invariant", "A backup capture used a session service")
    },
  },
)

/** The service as built: its value resolves, and its state reads ready, which a Query waits for. */
const built = <T>(service: Service<T>): Service<T> => {
  const state = { status: "ready", value: unread as T } as const
  return Object.assign(Object.create(service) as Service<T>, {
    ready: async () => unread as T,
    get: () => state,
    subscribe: () => () => {},
  })
}

/** A raw credential id for the sign-up key; oxide's envelope prefix for a backup. */
const metadataOf = (key: FixtureKey): Hex =>
  key.role === "sign-up" ? `0x${"c1".repeat(32)}` : `0x01${"ab".repeat(32)}0101${"00".repeat(60)}`

type Page = actual.AccountKeysParts["page"]

/** The keys installed on the account, answered from the open backup fixture. */
const readAuthKeys: Page["readAuthKeys"] = async () => {
  const fixture = backupFixture()
  if (fixture?.keys === "loading") return new Promise<never>(() => {})
  if (typeof fixture?.keys !== "object")
    throw new WalletError("unknown", "capture key read failed")
  const session = await sessionPubkeyHex()
  const entries = fixture.keys.map((key) => {
    const pubkey = keyPubkey(key, session)
    return {
      key: { qx: `0x${pubkey.slice(0, 64)}` as Hex, qy: `0x${pubkey.slice(64)}` as Hex },
      metadata: metadataOf(key),
    }
  })
  return { entries, authKeyCount: entries.length }
}

/**
 * The Passkeys sheet's key read. Under a backup fixture its wallet and contract services answer
 * `ready()`, as the capture already shows them built, and the page reads the fixture's keys.
 */
export const accountKeys: typeof actual.accountKeys = (query, own, reads) => {
  const real = actual.accountKeys(query, own, reads)
  const shown = actual.accountKeys(
    query,
    {
      ...own,
      wallet: built(own.wallet),
      contractService: built(own.contractService),
      page: Object.assign(Object.create(own.page) as Page, { readAuthKeys }),
    },
    reads,
  )
  return (address) => (backupFixture() ? shown : real)(address)
}
