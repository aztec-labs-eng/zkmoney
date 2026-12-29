// What a signed-in account looks up and asks with: a name, a request link and a request to a
// contact. Its payments run through the Session's bridged flows (`bridged.ts`, and
// internal-docs/mobile/README.md, "Paying and requesting").
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  derived,
  liveStore,
  memoryStore,
  normalizeTag,
  randomCodeRequestId,
  type ReadonlyStore,
  type RegistryTagResolution,
  type Requests,
} from "@obsidion/front-core/headless"
import {
  createAndStoreRequestLink,
  type RequestLinkStore,
} from "@obsidion/wallet-features/flows/requests/requestLinkCreation"
import {
  encodeLinkFragment,
  encodePaylinkInline,
  LinkKind,
  TRANSFER_MEMO_MAX_BYTES,
  truncateUtf8,
  type ObsidionAccount,
  type PaylinkParams,
  type TokenService,
} from "@obsidion/sdk"
import type { requestFromContact } from "@obsidion/wallet-features/flows/contacts/contactPay"
import type { ShareableRequest } from "@obsidion/wallet-features/flows/requests/shortRequest"
import type { shortRequestLink } from "@obsidion/wallet-features/flows/requests/shortRequestLink"
import type { ContactRequest, FoundTag, Payment, RequestLinkShare, TagQuery } from "../protocol"

/** How long a request link asks, as the web wallet's. */
const REQUEST_LASTS_MS = 7 * 86_400_000

export interface PaymentsDeps {
  account: Pick<ObsidionAccount, "getAddress">
  /** Main's token. */
  token: Pick<TokenService, "fetchTokenInformation">
  /** The Session's request links. */
  requests: RequestLinkStore & Pick<Requests, "cancel" | "list">
  /** Reads the account a name in its registered form is registered to. */
  resolveTag(tag: string): Promise<RegistryTagResolution>
  /** The account's name, which a request link asks for. */
  tag: string
  /** What a link names its rollup by. */
  networkId: string
  /** The web wallet a request link opens in. */
  linkOrigin: string
  /** Sends a request to a contact over XMTP, and records it once it reached them. */
  askContact(request: Parameters<typeof requestFromContact>[1], signal: AbortSignal): Promise<void>
  /** A request link's short form over the Session's short links, as the web's Receive holds it. */
  shortLink(request: ShareableRequest): ShortRequestLink
  now: () => number
}

type ShortRequestLink = ReturnType<typeof shortRequestLink>

export interface Payments {
  findTag(query: TagQuery): Promise<FoundTag>
  createRequestLink(request: Payment): Promise<{ url: string; id: string }>
  /**
   * Hands out the link `createRequestLink` made last and lists its request in Activity. Its first
   * hand-out publishes its short form.
   * `publishing` comes with the hand-out that started the publish, and reads true until it ends.
   */
  shareRequestLink(id: string): { url: string; publishing?: ReadonlyStore<boolean> }
  /** The link `createRequestLink` made last, with what its hand-out shares and its code holds. */
  requestLink: ReadonlyStore<RequestLinkShare | undefined>
  /** Ends early once `signal` aborts, as a web screen's request does when the screen closes. */
  requestFromContact(request: ContactRequest, signal: AbortSignal): Promise<null>
}

/** A link's address: the short form when the create announced it, else the whole link. */
export const paylinkUrl = (origin: string, link: PaylinkParams) =>
  `${origin}/link#${
    link.seed ? encodeLinkFragment(LinkKind.Paylink, link.seed) : encodePaylinkInline(link)
  }`

export function openPayments(deps: PaymentsDeps): Payments {
  /**
   * Receive makes a new request link as the person types, which replaces the one before. Only this
   * page knows which is newest, so a link from before a relaunch stays pending, and in Activity if
   * it was handed out.
   */
  let asked = 0
  /** The newest link, which Receive shows, and its short form. */
  const shown = memoryStore<{ id: string; link: ShortRequestLink } | undefined>(undefined)

  return {
    async findTag({ tag: input }) {
      const tag = normalizeTag(input)
      if (!tag) throw new WalletError("name.invalid", `"${input}" is not a name`)
      const found = await deps.resolveTag(tag)
      if (found.status === "resolved") return { tag, payable: true, address: found.l2Address }
      return { tag, payable: false, ...(found.status === "staleRollup" && { notUpgraded: true }) }
    },

    async createRequestLink({ amount, note }) {
      const turn = ++asked
      const { address, decimals, symbol } = await deps.token.fetchTokenInformation()
      const { url, row } = await createAndStoreRequestLink(
        {
          requestId: randomCodeRequestId(),
          compact: true,
          requesterTag: deps.tag,
          requesterAddress: deps.account.getAddress().toString(),
          tokenAddress: address,
          tokenDecimals: decimals,
          tokenSymbol: symbol,
          networkId: deps.networkId,
          baseUrl: deps.linkOrigin,
          amountInput: amount,
          noteInput: note ?? "",
          durationMs: REQUEST_LASTS_MS,
          now: deps.now(),
        },
        deps.requests,
        // The link carries no deposit address.
        async () => undefined,
      )
      // A replaced link is cancelled, which takes a handed-out one off Activity. A paid one stays paid.
      const replaced = turn === asked ? shown.get()?.id : row.id
      if (turn === asked)
        shown.set({
          id: row.id,
          link: deps.shortLink({
            requestId: row.id,
            url,
            amountAtomic: row.amountAtomic,
            tokenDecimals: row.tokenDecimals,
          }),
        })
      if (replaced) void bestEffort("unknown", deps.requests.cancel(replaced, deps.now()))
      return { url, id: row.id }
    },

    shareRequestLink(id) {
      const made = shown.get()
      if (made?.id !== id) throw new WalletError("invariant", "the page shows another request link")
      const { view, publish } = made.link
      const before = view.get().status
      void bestEffort("storage.unavailable", deps.requests.list(id))
      publish()
      const { url, status } = view.get()
      if (before === "publishing" || status !== "publishing") return { url }
      return { url, publishing: derived([view], (shown) => shown.status === "publishing") }
    },

    // Follows the newest link's short form while the app reads it, as the web's Receive renders it.
    requestLink: liveStore<RequestLinkShare | undefined>(undefined, {
      whileSubscribed(set) {
        let unfollow = () => {}
        const follow = () => {
          unfollow()
          unfollow = () => {}
          const made = shown.get()
          if (!made) return set(undefined)
          const show = () => set({ id: made.id, ...made.link.view.get() })
          unfollow = made.link.view.subscribe(show)
          show()
        }
        const stop = shown.subscribe(follow)
        follow()
        return () => {
          stop()
          unfollow()
        }
      },
    }),

    async requestFromContact({ tag: input, amount, note }, signal) {
      const tag = normalizeTag(input)
      if (!tag) throw new WalletError("name.invalid", `"${input}" is not a name`)
      await deps.askContact(
        {
          tag,
          requesterTag: deps.tag,
          amountDisplay: amount,
          // A request carries its note in the memo a send can fit, as the web wallet's form cuts it.
          ...(note && { note: truncateUtf8(note, TRANSFER_MEMO_MAX_BYTES) }),
        },
        signal,
      )
      return null
    },
  }
}
