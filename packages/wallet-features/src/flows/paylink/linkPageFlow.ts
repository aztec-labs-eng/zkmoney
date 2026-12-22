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

export type LinkPageSession = Session & {
  page: StashPage &
    LinkPage &
    Pick<Page, "networkId" | "platform"> & {
      chain: Pick<PageChainCore, "resolveTag">
      noirWasm(): Promise<unknown>
    }
}

export interface LinkPageInputs {
  home: () => void
}

export interface LinkPageDeps {
  session: LinkPageSession
  fragment: string
  visitor: boolean
}

export interface LinkPageFlow {
  state: ReadonlyStore<LinkPageState>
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
  const watchStatus = () => {
    stopWatch?.()
    dispatch({ type: "watching" })
    stopWatch = watchLink(
      session,
      fragment,
      (link) => dispatch({ type: "read", link }),
      (e) =>
        page.platform.errors.report(e, "paylink:status", {
          message: fmt(copy.statusFailed, { reason: page.platform.errors.message(e) }),
        }),
      (noteRead) => dispatch({ type: "settled", noteRead }),
    )
  }
  const check = () => {
    const rollupAddress = page.networkId.get()
    if (!rollupAddress) return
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
