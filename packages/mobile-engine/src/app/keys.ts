// The account's passkeys, as the Passkeys sheet lists them: front-core's key read over the
// passkey that signed in and the sign-in's own chain reads, and the slice the app draws. Nothing
// here signs.
import { WalletError } from "@obsidion/core/errors"
import {
  accountKeys,
  derived,
  deriveBootstrapKey,
  liveStore,
  memoryStore,
  resolveOxideIdentity,
  selectKeyList,
  signedInPasskey,
  type AccountKeys,
  type AccountKeysPorts,
  type OxideIdentityDeps,
  type QueryEntry,
  type QueryFactory,
  type QueryState,
  type ReadonlyStore,
} from "@obsidion/front-core"
import { providerNameFor } from "@obsidion/passkey-web"
import type { EngineKeys, KeysAction } from "../protocol"
import type { SignedIn } from "./signIn"

/** The keys L1 lists for the account, or `unverified` while no registered account is there. */
export type AccountKeysEntry = QueryEntry<AccountKeys | "unverified">

type KeysRead = QueryState<AccountKeys | "unverified">

export interface AccountKeysDeps {
  query: QueryFactory
  /** The account's L2 address. */
  address: string
  /** The sign-in that opened it. */
  found: SignedIn
  /** What names an account on Ethereum, as the sign-in reads it. */
  generations(): Promise<OxideIdentityDeps>
  reader: AccountKeysPorts["reader"]
}

/**
 * The account's key read, over the passkey that signed in, whose facts the page holds for this
 * launch alone. Only a passkey this launch created names its manager: the phone keeps no record of
 * the others.
 */
export function openAccountKeys({
  query,
  address,
  found,
  generations,
  reader,
}: AccountKeysDeps): AccountKeysEntry {
  const passkey = signedInPasskey()
  passkey.signedIn({
    credentialId: found.credentialId,
    pubkeyHex: found.pubkeyHex,
    role: found.role,
    backupEligible: found.backupEligible,
    ...(found.aaguid && { aaguid: found.aaguid }),
    passkeys: found.passkeys,
  })
  const bootstrap = deriveBootstrapKey(found.msk).address
  return accountKeys(query, {
    identity: async (at) => resolveOxideIdentity(await generations(), bootstrap, at),
    reader,
    sessionPubkey: async () => {
      const held = passkey.get()
      if (!held) throw new WalletError("invariant", "no passkey has signed in")
      return held.pubkeyHex
    },
    providerFor: (pubkeyHex) => {
      const held = passkey.get()
      return held?.pubkeyHex === pubkeyHex ? providerNameFor(held.aaguid) : undefined
    },
  })(address)
}

const keysOf = ({ keys, refreshing }: ReturnType<typeof selectKeyList>): EngineKeys => {
  if (keys === undefined) return { status: "loading" }
  if (keys === "unreadable" || keys === "unverified") return { status: keys }
  return {
    status: "ready",
    rows: keys.rows,
    count: keys.authKeyCount,
    ...(refreshing && { refreshing: true }),
  }
}

export interface KeysSlice {
  /** Absent until the Passkeys sheet asks for the keys. */
  state: ReadonlyStore<EngineKeys | undefined>
  act(action: KeysAction): Promise<null>
}

/**
 * `EngineState.account.keys`: the signed-in account's keys, from the sheet's first ask on. Each
 * ask reads them again. A list on screen stays, marked refreshing, while it is read again; after a
 * failed read the slice is loading until the next read lands.
 */
export function openKeys(keys: () => AccountKeysEntry): KeysSlice {
  /** The read the sheet asked for, and the state its last ask waits to see replaced. */
  const asked = memoryStore<{ entry: AccountKeysEntry; waiting?: KeysRead } | undefined>(undefined)
  const read = liveStore<KeysRead | undefined>(undefined, {
    whileSubscribed(set) {
      let follows = () => {}
      const follow = () => {
        follows()
        const entry = asked.get()?.entry
        follows = entry?.subscribe(() => set(entry.get())) ?? (() => {})
        set(entry?.get())
      }
      const stop = asked.subscribe(follow)
      follow()
      return () => {
        stop()
        follows()
      }
    },
  })
  return {
    state: derived([asked, read], (ask, state) =>
      ask && state ? keysOf(selectKeyList(state, ask.waiting)) : undefined,
    ),
    async act() {
      const held = asked.get()
      const entry = held?.entry ?? keys()
      const at = entry.get()
      const waiting = at.status === "ready" && at.error === undefined ? undefined : at
      // The first ask subscribes, which reads.
      if (held) entry.refresh()
      asked.set({ entry, ...(waiting && { waiting }) })
      return null
    },
  }
}
