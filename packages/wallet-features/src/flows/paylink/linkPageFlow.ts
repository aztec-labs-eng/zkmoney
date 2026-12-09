/**
 * The link page, `/link#fragment` for a full link. A signed-in browser stashes the link and goes
 * Home, where it claims. Otherwise the page fetches what the link's reads register next, reports the
 * link's opening once its network is known, and reads the link's status while it can.
 */
import { WalletError } from "@obsidion/core/errors"
import {
  bestEffort,
  memoryStore,
  stashClaimLink,
  type Page,
  type PageChainCore,
  type ReadonlyStore,
  type Session,
} from "@obsidion/front-core/headless"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/sdk"
import { fmt } from "../../fmt"
import copy from "../../paylink/LinkViewScreen/LinkViewScreen.copy"
import { seededLink, watchLink, type StashPage } from "./linkStatus"
import { linkPageTransition, type LinkPageEvent, type LinkPageState } from "./linkPageTransition"
import { emitLinkOpened, type LinkPage } from "./sponsoredPaylink"

/** The session the link page runs in: its page's network and platform, and what a link's read needs. */
export type LinkPageSession = Session & {
  page: StashPage &
    LinkPage &
    Pick<Page, "networkId" | "platform"> & {
      chain: Pick<PageChainCore, "resolveTag">
      /** The witness wasm a link's reads simulate with. */
      noirWasm(): Promise<unknown>
    }
}

export interface LinkPageInputs {
  /** Goes Home, where a signed-in browser claims the stashed link. */
  home: () => void
}

export interface LinkPageDeps {
  /**
   * The session the page opened in. A signup on the page replaces it, and the reads go on: they
   * read only the page and its wallet and contracts, which outlive every session.
   */
  session: LinkPageSession
  fragment: string
  /** No account was entered in this browser when the page opened. */
  visitor: boolean
}

export interface LinkPageFlow {
  state: ReadonlyStore<LinkPageState>
  /** Reads the link's status again. */
  retryStatus(): void
  start(signal: AbortSignal): void
}

export function openLinkPageFlow(
  { session, fragment, visitor }: LinkPageDeps,
  latest: () => LinkPageInputs,
): LinkPageFlow {
  const decoded = ((): Pick<LinkPageState, "link" | "unsupported"> => {
    try {
      return { link: fragment ? seededLink(session.page, fragment) : null, unsupported: false }
    } catch (e) {
      return {
        link: null,
        unsupported: e instanceof WalletError && e.code === "paylink.emailUnsupported",
      }
    }
  })()
  const state = memoryStore<LinkPageState>({
    ...decoded,
    handoff: !visitor && decoded.link !== null,
    statusSettled: false,
    noteMissed: false,
  })
  const dispatch = (event: LinkPageEvent) => state.set(linkPageTransition(state.get(), event))
  const { page } = session
  let opened = false
  let stopWatch: (() => void) | undefined
  /** Reads the link's status. It needs no passkey: the visitor page says when a link is claimed. */
  const watchStatus = () => {
    stopWatch?.()
    dispatch({ type: "watching" })
    stopWatch = watchLink(
      session,
      fragment,
      (link) => dispatch({ type: "read", link }),
      // A failed read keeps the decoded link but tells the user its status is unverified.
      (e) =>
        page.platform.errors.report(e, "paylink:status", {
          message: fmt(copy.statusFailed, { reason: page.platform.errors.message(e) }),
        }),
      (noteRead) => dispatch({ type: "settled", noteRead }),
    )
  }
  /** Reports the opening and starts the reads once the network is known. */
  const check = () => {
    const rollupAddress = page.networkId.get()
    if (!rollupAddress) return
    // The claim funnel's top for the visitor page, once per page.
    if (!opened) {
      opened = true
      emitLinkOpened(page.platform.telemetry, rollupAddress, fragment)
    }
    if (!stopWatch) watchStatus()
  }
  return {
    state: state.readonly,
    retryStatus() {
      if (stopWatch) watchStatus()
    },
    start(signal) {
      const { handoff, link } = state.get()
      if (handoff) {
        stashClaimLink(page.platform.storage.tabStash, fragment)
        latest().home()
        return
      }
      if (!link) return
      // Fetched while the PXE registers the escrow's class, which needs no network: the simulator's
      // wasm, and the token and ClaimFPC artifacts an unclaimed link's reads register next.
      void bestEffort("unknown", page.noirWasm())
      for (const contract of [DEFAULT_CONTRACTS.oxideToken, DEFAULT_CONTRACTS.claimFpc])
        void bestEffort("unknown", getHardcodedArtifact(contract))
      const stop = page.networkId.subscribe(check)
      signal.addEventListener("abort", () => {
        stop()
        stopWatch?.()
        stopWatch = undefined
      })
      check()
    },
  }
}
