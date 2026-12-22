import { CompleteAddress } from "@aztec-labs/stdlib/contract"
import {
  AUTH_TYPE,
  type AlphaAuthService,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import type { AccountState, WebAuthnData } from "../../types"
import type { Database, Write } from "../store/database"
import type { Sourced } from "../store/legacyStore"
import { encodeRecord, persistentStore } from "../store/persistentStore"
import { WalletError } from "../errors"
import { readyOf, service, type Service, type ServiceState } from "../runtime/service"
import { derived, memoryStore, type ReadonlyStore } from "../store/store"
import { migrateAccount } from "../../storageMigrations/account"

export interface AccountDeps {
  wallet: Service<ObsidionWallet>
  contractService: Service<ContractService>
  accounts: Pick<AccountRecord, "get">
  auth(wallet: ObsidionWallet): AlphaAuthService
  handoff?: ObsidionAccount
}

export interface AccountService extends Service<ObsidionAccount> {
  handOff(account: ObsidionAccount): void
}

export function openAccount(deps: AccountDeps): AccountService {
  const handed = memoryStore(deps.handoff)
  const unlocked = service(
    "account",
    { from: [deps.wallet, deps.contractService], retry: "manual" },
    async ([wallet]) => handed.get() ?? (await unlock(wallet, deps)) ?? null,
  )
  const state = derived(
    [unlocked, handed],
    (s, account): ServiceState<ObsidionAccount> =>
      account
        ? { status: "ready", value: account }
        : s.status === "ready"
        ? s.value
          ? { status: "ready", value: s.value }
          : { status: "pending" }
        : s,
  )
  return {
    ...state,
    name: unlocked.name,
    ready: (signal) => readyOf(state, unlocked.name, signal),
    retry: unlocked.retry,
    close: unlocked.close,
    handOff: (account) => handed.set(account),
  }
}

async function unlock(wallet: ObsidionWallet, deps: AccountDeps) {
  const stored = await deps.accounts.get()
  if (!stored) return undefined
  const service = deps.auth(wallet)
  const authProvider = await service.getAuthProvider()
  if (!authProvider) return undefined
  const secretKey = await service.getSecretKey()
  if (!secretKey) throw new WalletError("account.unlockFailed")

  return wallet.getObsidionAccountWallet(secretKey, authProvider, {
    completeAddress: await CompleteAddress.fromString(stored.completeAddress),
    register: true,
  })
}

export type AccountEvent =
  | { type: "saved"; completeAddress: string; signer: WebAuthnData }
  | { type: "moved"; completeAddress: string; signer: WebAuthnData }
  | { type: "signerReplaced"; signer: WebAuthnData }
  | { type: "entered" }

export function accountTransition(
  record: AccountState | undefined,
  event: AccountEvent,
  now: number,
): AccountState | undefined {
  switch (event.type) {
    case "saved":
    case "moved": {
      const stored = event.type === "moved" ? record?.signKeyConfig.webauthnData : undefined
      return {
        completeAddress: event.completeAddress,
        signKeyConfig: { type: AUTH_TYPE.WEB_AUTHN, webauthnData: stored ?? event.signer },
        enteredAt: record?.enteredAt,
      }
    }
    case "signerReplaced":
      if (record?.signKeyConfig.type !== AUTH_TYPE.WEB_AUTHN) return undefined
      return { ...record, signKeyConfig: { ...record.signKeyConfig, webauthnData: event.signer } }
    case "entered":
      if (!record || record.enteredAt !== undefined) return undefined
      return { ...record, enteredAt: now }
  }
}

export interface AccountRecord {
  readonly view: ReadonlyStore<Sourced<AccountState | undefined> & { failed: boolean }>
  readonly ready: Promise<void>
  get(w?: Write): Promise<AccountState | undefined>
  apply(event: AccountEvent, w?: Write): Promise<AccountState | undefined>
}

const CURRENT = "current"
const KEY = `acct/account/${CURRENT}`

export function createAccountRecord({
  db,
  now,
}: {
  db: Database
  now: () => number
}): AccountRecord {
  const store = persistentStore<AccountState>(db, {
    prefix: "acct/account",
    version: 1,
    id: () => CURRENT,
    load: "all",
    migrate: (from, w) => migrateAccount(from, w, { db, key: KEY }),
  })
  return {
    view: derived([store.view], ({ records, loaded, failed }) => ({
      value: records[0],
      loaded,
      failed,
    })),
    ready: store.ready,
    get: (w) => store.get(CURRENT, w),
    apply: async (event, w) => {
      const change = (s: AccountState | undefined) => accountTransition(s, event, now())
      if (w) return store.apply(CURRENT, change, w)
      const failed = await store.ready.then(
        () => undefined,
        (error: unknown) => ({ error }),
      )
      if (!failed) return store.apply(CURRENT, change)
      if (event.type !== "saved") throw failed.error
      const replacement = accountTransition(undefined, event, now())
      await db.write(async (at) => {
        if ((await at.get(KEY)) !== undefined) throw failed.error
        at.put(KEY, encodeRecord(replacement))
      })
      return replacement
    },
  }
}
