import type { Hex } from "viem"
import {
  AccountServiceClient,
  accountServiceFor,
  collectOnboardingKeys,
  memoryStore,
  offerClaimLink,
  readStash,
  type Claims,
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
  pastUserLink,
  type PastUserClaimDeps,
  type PastUserListing,
  type PastUserProof,
} from "./pastUserClaim"

const VERIFIED_KEY = "zkm.pastUserVerified"
const checkKey = (owner: string) => `zkm.pastUserCheck.${owner}`
/** The query a link to the past-user check carries, as the site's Verify wallet sends it. */
const PAST_USER_PARAM = "welcome-back"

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
  claims: Pick<Claims, "request">,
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
  const tryStash = (write: () => void) => bestEffortSync("storage.unavailable", write, undefined)
  /**
   * `owner`'s check as the tab remembers it: only a passed one survives a reload. A proof spent
   * before any tag took it earned only its paylink.
   */
  const recall = (owner: string | undefined): PastUserState => {
    if (!owner) {
      const verified = state.get().verified
      if (!verified) return { step: "connect" }
      const linked = verified.spent && verified.tag === undefined
      return { step: linked ? "linked" : "confirmed", account: verified.account }
    }
    const saved = readStash<PastUserState>(stash, checkKey(owner), JSON.parse)
    return saved?.step === "confirmed"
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
    openFromUrl(url: URL): URL | undefined {
      if (!url.searchParams.has(PAST_USER_PARAM)) return undefined
      patch({ open: true })
      const bare = new URL(url)
      bare.searchParams.delete(PAST_USER_PARAM)
      return bare
    },
    setVerified,
    /** "Used zk.money before": the old wallet signs, this browser proves. */
    async check(account: Hex, obsidionAccount: ObsidionAccount | undefined) {
      const owner = obsidionAccount?.getAddress().toString()
      patch({ running: true })
      dispatch(owner, { type: "connected", account })
      try {
        const signature = await sign(account)
        dispatch(owner, { type: "signed" })
        if (obsidionAccount) {
          const keys = await collectOnboardingKeys({ auth }, obsidionAccount)
          const claimed = await claimPastUser(signature, {
            keys,
            accountService: accountServiceFor(config, keys, now),
            prove: prover.prove,
          })
          // Home's claim review opens on the link, unless another link waits there already.
          if (claimed.listed && claimed.fragment && offerClaimLink(stash, claimed.fragment))
            claims.request(claimed.fragment)
          dispatch(
            owner,
            !claimed.listed
              ? { type: "ended", step: "not_found" }
              : claimed.spent
              ? { type: "ended", step: "linked" }
              : { type: "confirmed" },
          )
        } else {
          const accountService = new AccountServiceClient(config.accountServiceUrl, {
            readOnly: true,
          })
          // The paylink is read with the plain signature while the tag's proof is made. A signer
          // off the list ends as not found even when the proof fails.
          const read = pastUserLink(accountService, signature)
          const proven = await prover.proveForGrant(signature).catch(async (err: unknown) => {
            if (!(await read).listed) return { listed: false as const }
            throw err
          })
          const linked = await read
          if (!proven.listed || !linked.listed)
            dispatch(owner, { type: "ended", step: "not_found" })
          else {
            const { proof, publicInputs } = proven
            const { fragment, spent, linkUnread } = linked
            if (linkUnread) dispatch(owner, { type: "failed", error: "pastUser.unchecked" })
            // A proof spent before earns no free tag: only the paylink, when the address holds one.
            else if (spent && !fragment) dispatch(owner, { type: "ended", step: "claimed" })
            else {
              setVerified({
                account,
                proof,
                publicInputs,
                ...(fragment ? { fragment } : {}),
                ...(spent ? { spent } : {}),
              })
              dispatch(owner, spent ? { type: "ended", step: "linked" } : { type: "confirmed" })
            }
          }
        }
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
    /**
     * A grant refused the owner-less proof as spent: the check ends on its paylink, which still pays
     * the signup's deposit, or as claimed without one.
     */
    claimedAtGrant() {
      const verified = state.get().verified
      if (verified?.fragment) {
        // No tag holds the proof's grant now, so the pass earns only the paylink.
        const { tag, ...kept } = verified
        setVerified({ ...kept, spent: true })
        dispatch(undefined, { type: "ended", step: "linked" })
      } else {
        setVerified(undefined)
        dispatch(undefined, { type: "ended", step: "claimed" })
      }
      patch({ open: true })
    },
  }
}
