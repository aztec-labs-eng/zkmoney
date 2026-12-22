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

const VERIFIED_KEY = "zkm.pastUserVerified.v2"
const checkKey = (owner: string) => `zkm.pastUserCheck.v2.${owner}`
export const PAST_USER_PARAM = "welcome-back"

export interface PastUserProver {
  prove: PastUserClaimDeps["prove"]
  proveForGrant(signature: Hex): Promise<PastUserListing<PastUserProof>>
}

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
  const tryStash = (write: () => void) => bestEffortSync("storage.unavailable", write, undefined)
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
    async check(
      account: Hex,
      obsidionAccount: ObsidionAccount | undefined,
      linkStatus: PastUserLinkStatus,
      registered = false,
    ) {
      const owner = obsidionAccount?.getAddress().toString()
      const unclaimed = async (fragment: string | undefined) => {
        if (fragment === undefined) return { fragment, confirmed: false }
        const read = await bestEffort("paylink.statusUnread", linkStatus(fragment).read())
        if (!read) return { fragment, confirmed: false }
        const open = read.link.status === "unclaimed"
        return { fragment: open ? fragment : undefined, confirmed: open }
      }
      patch({ running: true })
      let shown = true
      let link = false
      dispatch(owner, { type: "connected", account })
      try {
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
          const claimed = registered
            ? await pastUserLink(deps.accountService, signature)
            : await claimPastUser(signature, deps)
          const handed = claimed.listed ? claimed.fragment : undefined
          const { fragment, confirmed } = await unclaimed(handed)
          link = confirmed
          const offered = fragment !== undefined && offerClaimLink(stash, fragment, true)
          if (offered) claims.request(fragment)
          if (!claimed.listed) dispatch(owner, { type: "ended", step: "not_found" })
          else if (claimed.linkUnread)
            dispatch(owner, { type: "failed", error: "pastUser.unchecked" })
          else if (!claimed.spent && !registered) dispatch(owner, { type: "confirmed" })
          else if (offered) dispatch(owner, { type: "ended", step: "linked" })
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
            else if (spent && !fragment) dispatch(owner, { type: "ended", step: "claimed" })
            else {
              setVerified({
                account,
                proof,
                publicInputs,
                ...(fragment ? { fragment } : {}),
                ...(spent ? { spent } : {}),
              })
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
    reset(owner: string | undefined) {
      if (!state.get().running && current(owner).step !== "confirmed")
        dispatch(owner, { type: "reset" })
    },
    recheck(owner: string | undefined) {
      if (state.get().running) return patch({ open: true })
      if (owner) tryStash(() => stash.remove(checkKey(owner)))
      dispatch(owner, { type: "reset" })
      patch({ open: true })
    },
    claimedAtGrant() {
      const verified = state.get().verified
      if (verified?.fragment) {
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
