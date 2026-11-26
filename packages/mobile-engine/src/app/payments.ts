// What a signed-in account sends: a payment to a name, a paylink and a request link
// (docs/mobile/README.md, "Paying and requesting").
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  mintRequestLink,
  normalizeTag,
  randomCodeRequestId,
  RequestLinkMintError,
  type OperationRecord,
  type QueryEntry,
  type QueryState,
  type ReadonlyStore,
  type RegistryTagResolution,
  within,
} from "@obsidion/front-core/headless"
import {
  sendToContact,
  type SendSession,
} from "@obsidion/wallet-features/flows/contacts/contactPay"
import {
  createSponsoredLink,
  voucherAvailable,
  type CreateLinkSession,
} from "@obsidion/wallet-features/flows/paylink/sponsoredPaylink"
import { operationEnded, until } from "@obsidion/wallet-features/operations/operations"
import type { PaymentLink } from "@obsidion/wallet-features/paylink/types"
import {
  encodeLinkFragment,
  encodePaylinkInline,
  LinkKind,
  type ObsidionAccount,
  type PaylinkParams,
  type TokenService,
} from "@obsidion/sdk"
import type { FoundTag, Payment, Sent, TagQuery } from "../protocol"
import type { Ending, Inclusion } from "./paymentStage"

/** How long a request link asks, as the web wallet's. */
const REQUEST_LASTS_MS = 7 * 86_400_000
/** As long as the sdk holds a send for the one before it. */
const INCLUDED_WAIT_MS = 5 * 60_000
/** How long a payment waits on the fee read before it leaves the payment to the node. */
export const FEE_READ_MS = 15_000

export interface PaymentsDeps {
  account: Pick<ObsidionAccount, "getAddress">
  /** Main's token. */
  token: Pick<TokenService, "fetchTokenInformation">
  /** The account's Session, which every payment runs in. */
  session: SendSession & CreateLinkSession
  /** Gives the Session's token what a payment needs and a balance read does not: its TEE signer. */
  prepare(): Promise<unknown>
  /**
   * Whether network fees are above what the ClaimFPC pays, from front-core's `highFees`. While they
   * are, the node refuses every payment the ClaimFPC pays.
   */
  feesTooHigh: QueryEntry<boolean>
  /** Reads the account a name in its registered form is registered to. */
  resolveTag(tag: string): Promise<RegistryTagResolution>
  /** The account's name, which a payment carries and a request link asks for. */
  tag: string
  /** What a link names its rollup by. */
  networkId: string
  /** The web wallet a request link opens in. */
  linkOrigin: string
  now: () => number
}

/**
 * A payment whose Operation holds its hash. `included` settles once the Operation ends, or five
 * minutes pass first, and says which. It never rejects.
 */
export type Paid<T> = T & { included: Promise<Inclusion> }

export interface Payments {
  findTag(query: TagQuery): Promise<FoundTag>
  send(payment: Payment & TagQuery): Promise<Paid<Sent>>
  createPaylink(payment: Payment): Promise<Paid<Sent & { url: string }>>
  createRequestLink(request: Payment): Promise<{ url: string }>
  /** How the Operation that sent `txHash` ended, with no time limit. */
  watch(txHash: string): Promise<Ending>
  /** The account's Operations still running, this page's or an earlier page's. */
  running: ReadonlyStore<readonly OperationRecord[]>
  /** Whether network fees are above what the ClaimFPC pays, read every minute while subscribed. */
  feesTooHigh: ReadonlyStore<QueryState<boolean>>
}

// ponytail: the app draws no token logo; the wallet token is a dollar.
const WALLET_ASSET = { logo: "", price: 1 }

/** A link's address: the short form when the create announced it, else the whole link. */
export const paylinkUrl = (origin: string, link: PaylinkParams) =>
  `${origin}/link#${
    link.seed ? encodeLinkFragment(LinkKind.Paylink, link.seed) : encodePaylinkInline(link)
  }`

export function openPayments(deps: PaymentsDeps): Payments {
  const { session } = deps
  const { operations } = session

  const ended = (txHash: string, signal?: AbortSignal) =>
    operationEnded(operations, (r) => r.txHash === txHash, signal).then(({ state }) =>
      state === "settled" ? ("mined" as const) : ("failed" as const),
    )

  /** "unknown" once five minutes pass on the Page's clock. */
  const givenUp = (signal: AbortSignal) => {
    const by = deps.now() + INCLUDED_WAIT_MS
    return until(
      session.page.wallClock,
      (t) => (t >= by ? ("unknown" as const) : undefined),
      signal,
    )
  }

  /**
   * Runs `flow` and returns once its Operation holds the hash: from there the chain decides, so the
   * app need not keep the page awake. A failure after that ends the Operation, which `included`
   * reports.
   */
  const pay = async (flow: () => Promise<{ txHash: string }>): Promise<Paid<Sent>> => {
    // The node would refuse it after the passkey and the proof. A failed or slow read lets the node
    // decide.
    deps.feesTooHigh.refresh()
    const above = within(deps.feesTooHigh.read(), "network fees", { ms: FEE_READ_MS })
    if (await bestEffort("unknown", above))
      throw new WalletError("sponsorship.feesTooHigh", "network fees are above the ClaimFPC's cap")
    await deps.prepare()
    const before = operations.live.get()
    const flowEnded = new AbortController()
    const running = flow()
    void running.then(
      () => flowEnded.abort(),
      () => flowEnded.abort(),
    )
    // This page's own Operation: a `sent` one an earlier page left is no live one here.
    const txHash = await until(
      operations.view,
      ({ records }) => {
        const live = operations.live.get()
        return records.find(
          (r) =>
            !r.background &&
            live.has(r.operationId) &&
            !before.has(r.operationId) &&
            r.state === "sent",
        )?.txHash
      },
      flowEnded.signal,
    ).catch(() => running.then((made) => made.txHash))
    void bestEffort("unknown", running)
    const waiting = new AbortController()
    const included = Promise.race([ended(txHash, waiting.signal), givenUp(waiting.signal)])
    void included.finally(() => waiting.abort())
    return { txHash, included }
  }

  return {
    async findTag({ tag: input }) {
      const tag = normalizeTag(input)
      if (!tag) throw new WalletError("name.invalid", `"${input}" is not a name`)
      const found = await deps.resolveTag(tag)
      if (found.status === "resolved") return { tag, payable: true, address: found.l2Address }
      return { tag, payable: false, ...(found.status === "staleRollup" && { notUpgraded: true }) }
    },

    async send({ amount, tag, note }) {
      const payee = normalizeTag(tag)
      if (!payee) throw new WalletError("name.invalid", `"${tag}" is not a name`)
      return pay(() =>
        sendToContact(
          session,
          {
            tag: payee,
            senderTag: deps.tag,
            amountDisplay: amount,
            ...(note && { note }),
            // Paying someone makes them a contact; a saved contact stays as it is.
            saveContact: true,
            walletAsset: WALLET_ASSET,
          },
          () => {},
        ),
      )
    },

    async createPaylink({ amount, note }) {
      // The create names the link before its passkey prompt, so it exists once the hash does.
      let link: PaymentLink | undefined
      const sent = await pay(async () => {
        const linkDeps = { rollupAddress: deps.networkId, session }
        // As the web's review sheet: the link carries a voucher whenever the allowance covers one.
        return createSponsoredLink(linkDeps, amount, undefined, {
          ...(note && { memo: note }),
          senderTag: deps.tag,
          onLink: (made) => (link = made),
          voucher: await voucherAvailable(linkDeps),
        })
      })
      if (!link) throw new WalletError("invariant", "the paylink create named no link")
      return { ...sent, url: link.url }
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

    watch: (txHash) => ended(txHash),
    running: operations.running,
    feesTooHigh: deps.feesTooHigh,
  }
}
