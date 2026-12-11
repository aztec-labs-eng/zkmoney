import type { Hex } from "viem"
import {
  AccountServiceClient,
  accountServiceFor,
  collectOnboardingKeys,
  memoryStore,
  offerClaimLink,
  readStash,
  stashPastUserLink,
  type AddressScreener,
  type Claims,
  type KeyedSession,
  type PageIdentityConfig,
  type PlatformL1Wallet,
  type PlatformTelemetry,
  type TabStash,
} from "@obsidion/front-core/headless"
import { bestEffort, bestEffortSync, WalletError } from "@obsidion/core/errors"
import type { ObsidionAccount } from "@obsidion/sdk"
import {
  pastUserOutcome,
  pastUserReducer,
  type PastUser,
  type PastUserEvent,
  type PastUserLinkStatus,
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

/** Versioned, so a pass that a build without screening kept is not recalled unscreened. */
const VERIFIED_KEY = "zkm.pastUserVerified.v2"
/** Versioned, so a pass a build without the paylink kept is not recalled. */
const checkKey = (owner: string) => `zkm.pastUserCheck.v2.${owner}`
/** The query a link to the past-user check carries, as the site's Verify wallet sends it. */
export const PAST_USER_PARAM = "welcome-back"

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
 * proof waits for a tag. `screener` is the page's, so the check reads the verdict its modal showed.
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
  screener: AddressScreener,
  telemetry: Pick<PlatformTelemetry, "onboardingEvent">,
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
    handOff(url, verified) {
      if (!verified) return url
      const next = new URL(url)
      next.searchParams.set(PAST_USER_PARAM, "")
      return next.toString()
    },
    setVerified,
    /** "Used zk.money before": the old wallet signs, this browser proves. */
    async check(
      account: Hex,
      obsidionAccount: ObsidionAccount | undefined,
      linkStatus: PastUserLinkStatus,
      registered = false,
    ) {
      const owner = obsidionAccount?.getAddress().toString()
      /**
       * `fragment` while its link can still be claimed, and whether a read confirmed it can. A
       * failed read says nothing, so the link is offered, and Home's claim sheet reads it again.
       */
      const unclaimed = async (fragment: string | undefined) => {
        if (fragment === undefined) return { fragment, confirmed: false }
        const read = await bestEffort("paylink.statusUnread", linkStatus(fragment).read())
        if (!read) return { fragment, confirmed: false }
        const open = read.link.status === "unclaimed"
        return { fragment: open ? fragment : undefined, confirmed: open }
      }
      patch({ running: true })
      /** Off when a check that earns only a paylink has none the tab can take: nothing to show. */
      let shown = true
      /** The check earned a paylink that a read says can still be claimed. */
      let link = false
      dispatch(owner, { type: "connected", account })
      try {
        // Screened again before the old wallet signs, as a withdrawal's recipient is before its burn:
        // a blocked address earns no tag and no paylink. A screener throw also stops the check.
        const verdict = await screener.screen(account).catch((cause: unknown) => {
          throw new WalletError("pastUser.unscreened", undefined, { cause })
        })
        if (!verdict.compliant) return dispatch(owner, { type: "ended", step: "blocked" })
        const signature = await sign(account)
        dispatch(owner, { type: "signed" })
        if (obsidionAccount) {
          const keys = await collectOnboardingKeys({ auth }, obsidionAccount)
          const deps = {
            keys,
            accountService: accountServiceFor(config, keys, now),
            prove: prover.prove,
          }
          // A registered account has its tag, so its check only reads the paylink.
          const claimed = registered
            ? await pastUserLink(deps.accountService, signature)
            : await claimPastUser(signature, deps)
          const handed = claimed.listed ? claimed.fragment : undefined
          const { fragment, confirmed } = await unclaimed(handed)
          link = confirmed
          // Home's claim review opens on the link, unless another link waits there already.
          const offered = fragment !== undefined && offerClaimLink(stash, fragment, true)
          if (offered) claims.request(fragment)
          if (!claimed.listed) dispatch(owner, { type: "ended", step: "not_found" })
          // A paylink read that failed fails the check, so trying again reads it.
          else if (claimed.linkUnread)
            dispatch(owner, { type: "failed", error: "pastUser.unchecked" })
          else if (!claimed.spent && !registered) dispatch(owner, { type: "confirmed" })
          else if (offered) dispatch(owner, { type: "ended", step: "linked" })
          // A spent proof that earned no paylink here, or whose paylink was claimed, ends as claimed.
          else if (!registered || (handed !== undefined && fragment === undefined))
            dispatch(owner, { type: "ended", step: "claimed" })
          else {
            shown = false
            dispatch(owner, { type: "reset" })
          }
        } else {
          const accountService = new AccountServiceClient(config.accountServiceUrl, {
            readOnly: true,
          })
          // The paylink and its status are read with the plain signature while the tag's proof is
          // made. A signer off the list ends as not found even when the proof fails.
          const read = pastUserLink(accountService, signature)
          const open = read.then((linked) => unclaimed(linked.listed ? linked.fragment : undefined))
          const proven = await prover.proveForGrant(signature).catch(async (err: unknown) => {
            if (!(await read).listed) return { listed: false as const }
            throw err
          })
          const linked = await read
          if (!proven.listed || !linked.listed)
            dispatch(owner, { type: "ended", step: "not_found" })
          else {
            const { proof, publicInputs } = proven
            const { spent, linkUnread } = linked
            const { fragment, confirmed } = await open
            link = confirmed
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
              // The link's page runs the signup next, which the link pays on the earned grant.
              if (fragment && !spent) stashPastUserLink(stash, fragment)
              dispatch(owner, spent ? { type: "ended", step: "linked" } : { type: "confirmed" })
            }
          }
        }
      } catch (err) {
        if (err instanceof WalletError && err.code === "pastUser.alreadyUsed")
          dispatch(owner, { type: "ended", step: "claimed" })
        else if (err instanceof WalletError && err.code === "pastUser.unscreened")
          dispatch(owner, { type: "failed", error: "pastUser.unscreened" })
        else
          dispatch(owner, {
            type: "failed",
            error: l1Wallet.isRejection(err) ? "pastUser.unsigned" : "pastUser.unchecked",
          })
      } finally {
        telemetry.onboardingEvent("past_user_check", {
          outcome: pastUserOutcome(current(owner)),
          link,
        })
        patch({ running: false, open: shown })
      }
    },
    /** Starts over unless a check is running or has passed. */
    reset(owner: string | undefined) {
      if (!state.get().running && current(owner).step !== "confirmed")
        dispatch(owner, { type: "reset" })
    },
    /**
     * Forgets `owner`'s passed check and opens a fresh one: only a check reads the paylink, which
     * a kept pass skips.
     */
    recheck(owner: string | undefined) {
      if (state.get().running) return patch({ open: true })
      if (owner) tryStash(() => stash.remove(checkKey(owner)))
      dispatch(owner, { type: "reset" })
      patch({ open: true })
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
