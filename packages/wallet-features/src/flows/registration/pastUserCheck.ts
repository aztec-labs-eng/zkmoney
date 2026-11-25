import type { Hex } from "viem"
import type { Config } from "wagmi"
import {
  accountServiceFor,
  collectOnboardingKeys,
  memoryStore,
  readStash,
  type PageIdentityConfig,
  type PlatformErrors,
  type PlatformL1Wallet,
} from "@obsidion/front-core"
import { bestEffortSync } from "@obsidion/core/errors"
import type { ObsidionAccount } from "@obsidion/sdk"
import {
  pastUserReducer,
  type PastUser,
  type PastUserEvent,
  type PastUserState,
  type PastUserVerified,
} from "@obsidion/wallet-features/registration/pastUser"
import {
  claimPastUser,
  PastUserAlreadyUsedError,
} from "@obsidion/wallet-features/flows/registration/pastUserClaim"
import type { TabKey, tabStash } from "../platform/storage/tabStash"
import type { WebAlphaAuthService } from "../platform/auth/WebAlphaAuthService"
import { NotPastUserError } from "../platform/pastUser/pastUserProof"
import {
  provePastUser,
  provePastUserForGrant,
  signPastUserMessage,
} from "../platform/pastUser/pastUserProver"

const VERIFIED_KEY = "zkm.pastUserVerified"
const checkKey = (owner: string): TabKey => `zkm.pastUserCheck.${owner}`

/**
 * The page's past-user check: one at a time, so closing its modal leaves it running and its result
 * reopens the modal. A passed check is kept for the tab, per account; before one, the owner-less
 * proof waits for a tag.
 */
export function createPastUser(
  stash: typeof tabStash,
  wagmi: Config,
  auth: WebAlphaAuthService,
  config: Pick<PageIdentityConfig, "accountServiceUrl" | "accountServiceTestMode">,
  errors: Pick<PlatformErrors, "sessionChanged">,
  l1Wallet: Pick<PlatformL1Wallet, "isRejection">,
): PastUser {
  const state = memoryStore({
    check: undefined as (PastUserState & { owner?: string }) | undefined,
    running: false,
    open: false,
    verified: readStash<PastUserVerified>(stash, VERIFIED_KEY, JSON.parse),
  })
  const patch = (next: Partial<ReturnType<typeof state.get>>) =>
    state.set({ ...state.get(), ...next })
  // Without tab storage the page keeps the check.
  const tryStash = (write: () => void) => bestEffortSync(write, undefined)
  /** `owner`'s check as the tab remembers it: only a passed one survives a reload. */
  const recall = (owner: string | undefined): PastUserState => {
    const saved = owner
      ? readStash<PastUserState>(stash, checkKey(owner), JSON.parse)
      : state.get().verified
    return saved && (!owner || (saved as PastUserState).step === "confirmed")
      ? { step: "confirmed", account: saved.account }
      : { step: "connect" }
  }
  /** The check `owner` sees: the running one, else its own. */
  const current = (owner: string | undefined, recalled = recall(owner)): PastUserState => {
    const { check, running } = state.get()
    return check && (running || check.owner === owner) ? check : recalled
  }
  const dispatch = (owner: string | undefined, event: PastUserEvent) => {
    const check = { owner, ...pastUserReducer(current(owner), event) }
    patch({ check })
    if (owner && check.step === "confirmed")
      tryStash(() => stash.set(checkKey(owner), JSON.stringify(check)))
  }
  const setVerified = (verified: PastUserVerified | undefined) => {
    patch({ verified })
    tryStash(() =>
      verified ? stash.set(VERIFIED_KEY, JSON.stringify(verified)) : stash.remove(VERIFIED_KEY),
    )
  }
  return {
    state: state.readonly,
    recall,
    current,
    setOpen: (open: boolean) => patch({ open }),
    setVerified,
    /** "Used zk.money before": the old wallet signs, this browser proves. */
    async check(account: Hex, obsidionAccount: ObsidionAccount | undefined) {
      const owner = obsidionAccount?.getAddress().toString()
      patch({ running: true })
      dispatch(owner, { type: "connected", account })
      try {
        const signature = await signPastUserMessage(wagmi, account)
        dispatch(owner, { type: "signed" })
        if (obsidionAccount) {
          const keys = await collectOnboardingKeys(
            { auth, page: { platform: { errors } } },
            obsidionAccount,
          )
          await claimPastUser(signature, {
            keys,
            accountService: accountServiceFor(config, keys),
            prove: (req) => provePastUser(config, req),
          })
        } else setVerified({ account, ...(await provePastUserForGrant(config, signature)) })
        dispatch(owner, { type: "confirmed" })
      } catch (err) {
        if (err instanceof NotPastUserError) dispatch(owner, { type: "ended", step: "not_found" })
        else if (err instanceof PastUserAlreadyUsedError)
          dispatch(owner, { type: "ended", step: "claimed" })
        else
          dispatch(owner, {
            type: "failed",
            error: l1Wallet.isRejection(err) ? "pastUser.unsigned" : "pastUser.unchecked",
          })
      } finally {
        patch({ running: false, open: true })
      }
    },
    /** Starts over unless a check is running or has passed. */
    reset(owner: string | undefined) {
      if (!state.get().running && current(owner).step !== "confirmed")
        dispatch(owner, { type: "reset" })
    },
    /** A grant refused the owner-less proof as spent: the check ends as claimed and says so. */
    claimedAtGrant() {
      setVerified(undefined)
      dispatch(undefined, { type: "ended", step: "claimed" })
      patch({ open: true })
    },
  }
}
