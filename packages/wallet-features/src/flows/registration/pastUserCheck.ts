import type { Hex } from "viem"
import {
  accountServiceFor,
  collectOnboardingKeys,
  memoryStore,
  readStash,
  type KeyedSession,
  type PageIdentityConfig,
  type PlatformL1Wallet,
  type TabStash,
} from "@obsidion/front-core/headless"
import { bestEffortSync, WalletError } from "@obsidion/core/errors"
import type { ObsidionAccount } from "@obsidion/sdk"
import {
  pastUserReducer,
  type PastUser,
  type PastUserEvent,
  type PastUserState,
  type PastUserVerified,
} from "../../registration/pastUser"
import {
  claimPastUser,
  type PastUserClaimDeps,
  type PastUserListing,
  type PastUserProof,
} from "./pastUserClaim"

const VERIFIED_KEY = "zkm.pastUserVerified"
/** Root, category, owner, and the signature and address nullifiers. */
const PUBLIC_INPUTS = 5

/** The proof the tab kept, unless it lacks the address nullifier, which the account service needs. */
function parseVerified(raw: string): PastUserVerified | undefined {
  const verified = JSON.parse(raw) as PastUserVerified
  return verified.publicInputs.length === PUBLIC_INPUTS ? verified : undefined
}
const checkKey = (owner: string) => `zkm.pastUserCheck.${owner}`

/** The front's past-user prover: a wallet off the list comes back `listed: false`. */
export interface PastUserProver {
  /** For the account a claim spends the proof on. */
  prove: PastUserClaimDeps["prove"]
  /** With no owner, for a grant before any passkey. */
  proveForGrant(signature: Hex): Promise<PastUserListing<PastUserProof>>
}

/**
 * The page's past-user check: one at a time, so closing its modal leaves it running and its result
 * reopens the modal. A passed check is kept for the tab, per account; before one, the owner-less
 * proof waits for a tag.
 */
export function createPastUser(
  stash: TabStash,
  sign: (account: Hex) => Promise<Hex>,
  prover: PastUserProver,
  auth: KeyedSession["auth"],
  config: Pick<PageIdentityConfig, "accountServiceUrl" | "accountServiceTestMode">,
  now: () => number,
  l1Wallet: Pick<PlatformL1Wallet, "isRejection">,
): PastUser {
  const state = memoryStore({
    check: undefined as (PastUserState & { owner?: string }) | undefined,
    running: false,
    open: false,
    verified: readStash(stash, VERIFIED_KEY, parseVerified),
  })
  const patch = (next: Partial<ReturnType<typeof state.get>>) =>
    state.set({ ...state.get(), ...next })
  // Without tab storage the page keeps the check.
  const tryStash = (write: () => void) => bestEffortSync("storage.unavailable", write, undefined)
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
        const signature = await sign(account)
        dispatch(owner, { type: "signed" })
        let listed: boolean
        if (obsidionAccount) {
          const keys = await collectOnboardingKeys({ auth }, obsidionAccount)
          listed = await claimPastUser(signature, {
            keys,
            accountService: accountServiceFor(config, keys, now),
            prove: prover.prove,
          })
        } else {
          const proven = await prover.proveForGrant(signature)
          if (proven.listed)
            setVerified({ account, proof: proven.proof, publicInputs: proven.publicInputs })
          listed = proven.listed
        }
        dispatch(owner, listed ? { type: "confirmed" } : { type: "ended", step: "not_found" })
      } catch (err) {
        if (err instanceof WalletError && err.code === "pastUser.alreadyUsed")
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
