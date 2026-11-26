// What a signed-in account looks up and asks with: a name and a request link. Its payments run
// through the Session's bridged flows (`bridged.ts`, and docs/mobile/README.md, "Paying and
// requesting").
import { WalletError } from "@obsidion/core/errors"
import {
  mintRequestLink,
  normalizeTag,
  randomCodeRequestId,
  RequestLinkMintError,
  type RegistryTagResolution,
} from "@obsidion/front-core/headless"
import {
  encodeLinkFragment,
  encodePaylinkInline,
  LinkKind,
  type ObsidionAccount,
  type PaylinkParams,
  type TokenService,
} from "@obsidion/sdk"
import type { FoundTag, Payment, TagQuery } from "../protocol"

/** How long a request link asks, as the web wallet's. */
const REQUEST_LASTS_MS = 7 * 86_400_000

export interface PaymentsDeps {
  account: Pick<ObsidionAccount, "getAddress">
  /** Main's token. */
  token: Pick<TokenService, "fetchTokenInformation">
  /** Reads the account a name in its registered form is registered to. */
  resolveTag(tag: string): Promise<RegistryTagResolution>
  /** The account's name, which a request link asks for. */
  tag: string
  /** What a link names its rollup by. */
  networkId: string
  /** The web wallet a request link opens in. */
  linkOrigin: string
  now: () => number
}

export interface Payments {
  findTag(query: TagQuery): Promise<FoundTag>
  createRequestLink(request: Payment): Promise<{ url: string }>
}

/** A link's address: the short form when the create announced it, else the whole link. */
export const paylinkUrl = (origin: string, link: PaylinkParams) =>
  `${origin}/link#${
    link.seed ? encodeLinkFragment(LinkKind.Paylink, link.seed) : encodePaylinkInline(link)
  }`

export function openPayments(deps: PaymentsDeps): Payments {
  return {
    async findTag({ tag: input }) {
      const tag = normalizeTag(input)
      if (!tag) throw new WalletError("name.invalid", `"${input}" is not a name`)
      const found = await deps.resolveTag(tag)
      if (found.status === "resolved") return { tag, payable: true, address: found.l2Address }
      return { tag, payable: false, ...(found.status === "staleRollup" && { notUpgraded: true }) }
    },

    async createRequestLink({ amount, note }) {
      const { address, decimals, symbol } = await deps.token.fetchTokenInformation()
      try {
        const { url } = mintRequestLink({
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
        })
        return { url }
      } catch (e) {
        if (e instanceof RequestLinkMintError)
          throw new WalletError("invariant", e.message, { cause: e })
        throw e
      }
    },
  }
}
