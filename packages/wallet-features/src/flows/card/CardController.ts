/**
 * The card tab's one controller: the state of the tab and the actions of its screens, over the flows.
 * State is the last read of the Card System and the Vaults, which are the truth: a reload reads them
 * again, so nothing here is persisted. One action runs at a time, because two of the user's L2
 * transactions on one note conflict (platform facts).
 */
import { WalletError, bestEffort } from "@obsidion/core/errors"
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core/headless"
import type { Application, VaultSummary } from "@obsidion/front-core/headless"
import type { VaultHandle } from "@obsidion/sdk"
import {
  applyForCard,
  cancelCard,
  completeIndependentWithdrawal,
  correctApplication,
  createAndFundVault,
  fastWithdraw,
  issueCard,
  lockCard,
  recoverControl,
  recoverVaults,
  replaceCard,
  requestIndependentWithdrawal,
  setSpendingCaps,
  topUpVault,
  unlockCard,
} from "./cardFlows"
import { cardEvents } from "./cardNotifications"
import { loadOverview, type CardOverview } from "./cardOverview"
import type { CardDeps } from "./cardPorts"

export type CardState =
  | { kind: "loading"; overview: CardOverview | undefined }
  | { kind: "ready"; overview: CardOverview; busy: CardAction | undefined; failed: unknown }
  | { kind: "failed"; overview: CardOverview | undefined; error: unknown }

/** The action that holds the tab, which screens show as progress. */
export type CardAction =
  | "applying"
  | "creating"
  | "issuing"
  | "locking"
  | "replacing"
  | "adding"
  | "withdrawing"
  | "requesting-exit"
  | "completing-exit"
  | "setting-caps"
  | "recovering"
  | "cancelling"

export interface CardController {
  readonly state: ReadonlyStore<CardState>
  refresh(): Promise<void>
  apply(application: Application, kycProof?: string): Promise<void>
  correctApplication(application: Application, kycProof?: string): Promise<void>
  createVault(units: bigint): Promise<string>
  issue(vault: string): Promise<void>
  lock(cardId: string): Promise<void>
  unlock(cardId: string): Promise<void>
  replace(cardId: string): Promise<void>
  cancel(cardId: string): Promise<void>
  topUp(vault: string, units: bigint): Promise<void>
  fastWithdraw(vault: string, units: bigint): Promise<void>
  requestExit(vault: string, units: bigint): Promise<void>
  completeExit(vault: string): Promise<void>
  setCaps(vault: string, caps: { perTxnCents: bigint; perDayCents: bigint }): Promise<void>
  recover(): Promise<void>
  /** Takes control of a Vault with the recovery key. */
  takeControl(vault: string): Promise<void>
}

export function createCardController(deps: CardDeps): CardController {
  const state = memoryStore<CardState>({ kind: "loading", overview: undefined })
  const handles = new Map<string, VaultHandle>()
  let running: CardAction | undefined

  const key = (address: string) => address.toLowerCase()
  const remember = (vault: VaultHandle) =>
    handles.set(key(vault.instance.address.toString()), vault)

  /** The Vault's handle: the one made or found in this session, else from a chain scan. */
  async function handleOf(address: string): Promise<VaultHandle | undefined> {
    const known = handles.get(key(address))
    if (known) return known
    for (const found of await deps.chain.scan()) remember(found)
    return handles.get(key(address))
  }
  async function need(address: string): Promise<VaultHandle> {
    const vault = await handleOf(address)
    if (!vault)
      throw new WalletError("invariant", `no Vault ${address} among this account's Vaults`)
    return vault
  }

  async function refresh(): Promise<void> {
    const before = state.get().overview
    try {
      const overview = await loadOverview(deps, (summary: VaultSummary) =>
        handleOf(summary.address),
      )
      state.set({ kind: "ready", overview, busy: running, failed: undefined })
      // A bell that cannot take the entries must not fail the tab: they come again with the next read.
      if (deps.notify) await bestEffort("unknown", deps.notify(cardEvents(overview, deps.now())))
    } catch (error) {
      state.set({ kind: "failed", overview: before, error })
    }
  }

  /** Runs one action, then reads again. A failure shows in the state and is thrown to the caller. */
  async function act<T>(action: CardAction, run: () => Promise<T>): Promise<T> {
    if (running) throw new WalletError("operation.running", `the card tab is busy: ${running}`)
    running = action
    const current = state.get()
    if (current.kind === "ready") state.set({ ...current, busy: action, failed: undefined })
    try {
      const result = await run()
      running = undefined
      await refresh()
      return result
    } catch (error) {
      running = undefined
      const now = state.get()
      if (now.kind === "ready") state.set({ ...now, busy: undefined, failed: error })
      throw error
    }
  }

  return {
    state: state.readonly,
    refresh,
    apply: (application, kycProof) =>
      act("applying", () => applyForCard(deps, application, kycProof).then(() => undefined)),
    correctApplication: (application, kycProof) =>
      act("applying", () => correctApplication(deps, application, kycProof).then(() => undefined)),
    createVault: (units) =>
      act("creating", async () => {
        const vault = await createAndFundVault(deps, units)
        remember(vault)
        return vault.instance.address.toString()
      }),
    issue: (address) =>
      act("issuing", async () => {
        await issueCard(deps, await need(address))
      }),
    lock: (id) => act("locking", () => lockCard(deps, id).then(() => undefined)),
    unlock: (id) => act("locking", () => unlockCard(deps, id).then(() => undefined)),
    replace: (id) =>
      act("replacing", async () => {
        for (const found of await deps.chain.scan()) remember(found)
        await replaceCard(deps, id, [...handles.values()])
      }),
    cancel: (id) => act("cancelling", () => cancelCard(deps, id).then(() => undefined)),
    topUp: (address, units) =>
      act("adding", async () => topUpVault(deps, await need(address), units)),
    fastWithdraw: (address, units) =>
      act("withdrawing", async () => fastWithdraw(deps, await need(address), units)),
    requestExit: (address, units) =>
      act("requesting-exit", async () => {
        await requestIndependentWithdrawal(deps, await need(address), units)
      }),
    completeExit: (address) =>
      act("completing-exit", async () => completeIndependentWithdrawal(deps, await need(address))),
    setCaps: (address, caps) =>
      act("setting-caps", async () => {
        await setSpendingCaps(deps, await need(address), caps)
      }),
    takeControl: (address) =>
      act("recovering", async () => recoverControl(deps, await need(address))),
    recover: () =>
      act("recovering", async () => {
        for (const vault of await recoverVaults(deps)) remember(vault)
      }),
  }
}
