// What a signed-in account sends: a payment to a name, a paylink and a request link
// (docs/mobile/README.md, "Paying and requesting").
import type { Pace } from "@obsidion/core/cadence"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  mintRequestLink,
  normalizeTag,
  randomCodeRequestId,
  RequestLinkMintError,
  type OperationRecord,
  type ReadonlyStore,
  type RegistryTagResolution,
} from "@obsidion/front-core/headless"
import {
  sendToContact,
  type SendSession,
} from "@obsidion/wallet-features/flows/contacts/contactPay"
import {
  createSponsoredLink,
  type CreateLinkSession,
} from "@obsidion/wallet-features/flows/paylink/sponsoredPaylink"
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

export interface PaymentsDeps {
  account: Pick<ObsidionAccount, "getAddress">
  /** Main's token. */
  token: Pick<TokenService, "fetchTokenInformation">
  /** The account's Session, which every payment runs in. */
  session: SendSession & CreateLinkSession
  /** Gives the Session's token what a payment needs and a balance read does not: its TEE signer. */
  prepare(): Promise<unknown>
  /** Reads the account a name in its registered form is registered to. */
  resolveTag(tag: string): Promise<RegistryTagResolution>
  /** What the page's waits run on. */
  pace: Pick<Pace, "wait">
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
}

// ponytail: the app draws no token logo; the wallet token is a dollar.
const WALLET_ASSET = { logo: "", price: 1 }

/** The first value `pick` reads from `store`, unless `stop` settles first. */
function until<T, R>(
  store: ReadonlyStore<T>,
  pick: (value: T) => R | undefined,
  stop?: Promise<unknown>,
): Promise<R> {
  return new Promise((resolve) => {
    // A store may call back inside `subscribe`, before its `off` exists.
    let off = () => {}
    const read = () => {
      const found = pick(store.get())
      if (found === undefined) return
      off()
      resolve(found)
    }
    off = store.subscribe(read)
    read()
    void stop?.then(off, off)
  })
}

const ENDINGS: Partial<Record<OperationRecord["state"], Ending>> = {
  settled: "mined",
  failed: "failed",
}

/** A link's address: the short form when the create announced it, else the whole link. */
export const paylinkUrl = (origin: string, link: PaylinkParams) =>
  `${origin}/link#${
    link.seed ? encodeLinkFragment(LinkKind.Paylink, link.seed) : encodePaylinkInline(link)
  }`

export function openPayments(deps: PaymentsDeps): Payments {
  const { session } = deps
  const { operations } = session

  const watch = (txHash: string) =>
    until(operations.view, ({ records }) => {
      const record = records.find((r) => r.txHash === txHash)
      return record && ENDINGS[record.state]
    })

  /** "unknown" once five minutes pass by the clock: a wake ends a wait early. */
  const givenUp = async () => {
    const started = deps.now()
    for (let left = INCLUDED_WAIT_MS; left > 0; left = INCLUDED_WAIT_MS - (deps.now() - started))
      await deps.pace.wait(left)
    return "unknown" as const
  }

  /**
   * Runs `flow` and returns once its Operation holds the hash: from there the chain decides, so the
   * app need not keep the page awake. A failure after that ends the Operation, which `included`
   * reports.
   */
  const pay = async (flow: () => Promise<{ txHash: string }>): Promise<Paid<Sent>> => {
    await deps.prepare()
    const before = operations.live.get()
    const running = flow()
    const txHash = await Promise.race([
      // This page's own Operation: a `sent` one an earlier page left is no live one here.
      until(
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
        running,
      ),
      running.then((made) => made.txHash),
    ])
    void bestEffort("unknown", running)
    return { txHash, included: Promise.race([watch(txHash), givenUp()]) }
  }

  return {
    async findTag({ tag: input }) {
      const tag = normalizeTag(input)
      if (!tag) throw new WalletError("name.invalid", `"${input}" is not a name`)
      const found = await deps.resolveTag(tag)
      return found.status === "resolved"
        ? { tag, payable: true, address: found.l2Address }
        : { tag, payable: false }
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
      const sent = await pay(() =>
        createSponsoredLink({ rollupAddress: deps.networkId, session }, amount, undefined, {
          ...(note && { memo: note }),
          senderTag: deps.tag,
          onLink: (made) => (link = made),
        }),
      )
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

    watch,
  }
}
