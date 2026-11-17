// What a signed-in account sends: a payment to a name, a paylink and a request link
// (docs/mobile/README.md, "Paying and requesting").
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import { PAYLINK_GRACE_PERIOD_SECONDS, PUBLIC_TX_LIMIT_USD } from "@obsidion/core/constants"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  buildTokenInTxService,
  checkPublicLimit,
  mintRequestLink,
  NOMINAL_USD_VALUATION,
  normalizeTag,
  payableRecipient,
  paylinkWindows,
  randomCodeRequestId,
  RegistrationPendingError,
  RequestLinkMintError,
  sponsorshipRefusal,
  type Contacts,
  type OperationHandle,
  type RegistryTagResolution,
} from "@obsidion/front-core"
import {
  encodeLinkFragment,
  encodePaylinkInline,
  LinkKind,
  type ClaimSponsorContext,
  type ObsidionAccount,
  type PaylinkParams,
  type PaylinkService,
  type TokenService,
  type TxHashCallback,
} from "@obsidion/sdk"
import { formatUnits, parseUnits } from "viem"
import type { FoundTag, PaidRequest, Payment, PaylinkPayment, Sent, TagQuery } from "../protocol"

/** How long a paylink can be claimed, as the web wallet's links. */
const CLAIM_WINDOW_SECONDS = 30n * 86_400n
/** How long a request link asks, as the web wallet's. */
const REQUEST_LASTS_MS = 7 * 86_400_000

export interface PaymentsDeps {
  node: AztecNode
  account: Pick<ObsidionAccount, "getAddress" | "makeSpendMetadataResolver">
  /** Main's token. */
  token: Pick<TokenService, "fetchTokenInformation" | "sendTokenSponsored" | "tokenAddress">
  /** Gives the token what a send needs and a balance read does not: its TEE signer. */
  prepare(): Promise<unknown>
  /**
   * The ClaimFPC a batch of the account's rides on the registered rail, with the subscribe leg it
   * carries while the account holds no note.
   */
  sponsor(): Promise<ClaimSponsorContext>
  /**
   * A batch on `sponsor` landed: notes the subscribe it carried, so the next batch rides without
   * asking again, and owes its FPC a refuel check. It never throws.
   */
  sponsorMined(sponsor: ClaimSponsorContext): void
  paylinks(): Promise<Pick<PaylinkService, "createSponsoredPaylink">>
  /** Whether a paylink made now can carry a voucher. Never rejects. */
  voucherAvailable(): Promise<boolean>
  /** The voucher rail, whose id a vouchered link's escrow holds. */
  voucherRail(): Promise<ClaimSponsorContext>
  /** Reads the account a name in its registered form is registered to. */
  resolveTag(tag: string): Promise<RegistryTagResolution>
  /** The account's contact book, which a payment adds its payee to. */
  contacts: Pick<Contacts, "all" | "addOrMergeContact" | "addEntry" | "removeEntry">
  msk: Fr
  /** The account's name, which a payment carries and a request link asks for. */
  tag?: string
  /** What a request link names its rollup by. */
  networkId: string
  /** The web wallet a link opens in. */
  linkOrigin: string
  now: () => number
}

/**
 * What the node took. `included` settles once its transaction is in a block, or failed after the
 * node took it. It never rejects.
 */
export type Paid<T> = T & { included: Promise<void> }

export interface Payments {
  findTag(query: TagQuery): Promise<FoundTag>
  /**
   * `op` is the operation that is the send's record: it holds what the send's row shows from
   * before the proof, and names the operation the send's stages report under.
   */
  send(
    payment: Payment & TagQuery & PaidRequest,
    op?: Pick<OperationHandle, "operationId" | "transfer">,
  ): Promise<Paid<Sent>>
  voucherAvailable(): Promise<boolean>
  createPaylink(
    payment: PaylinkPayment,
    operationId?: string,
  ): Promise<Paid<Sent & { url: string }>>
  createRequestLink(request: Payment): Promise<{ url: string }>
}

/** A link's address: the short form when the create announced it, else the whole link. */
export const paylinkUrl = (origin: string, link: PaylinkParams) =>
  `${origin}/link#${
    link.seed ? encodeLinkFragment(LinkKind.Paylink, link.seed) : encodePaylinkInline(link)
  }`

export function openPayments(deps: PaymentsDeps): Payments {
  const { node, account, token } = deps
  const from = account.getAddress()

  /**
   * A sponsored batch, answered once the node takes it. A failure before then is the answer; one
   * after is the chain's, which `included` waits out. `inBlock` runs once the batch is in a block.
   */
  const submit = async (
    sponsor: ClaimSponsorContext,
    run: (onTxHash: TxHashCallback) => Promise<{ txHash: string }>,
    inBlock?: () => Promise<unknown>,
  ): Promise<Paid<Sent>> => {
    let take: (txHash: string) => void = () => {}
    const taken = new Promise<string>((resolve) => {
      take = resolve
    })
    const landed = run(async (txHash) => take(txHash)).then(({ txHash }) => {
      take(txHash)
      return txHash
    })
    const included = taken
      .then(() => landed)
      .then(
        async () => {
          deps.sponsorMined(sponsor)
          if (inBlock) await bestEffort("unknown", inBlock())
        },
        (e: unknown) => console.warn("[tx.failed]", e),
      )
    try {
      return { txHash: await Promise.race([taken, landed]), included }
    } catch (e) {
      throw sponsorshipFailure(e)
    }
  }

  /** The ClaimFPC context the account's next batch rides. */
  const sponsor = () => deps.sponsor().catch((e: unknown) => Promise.reject(sponsorshipFailure(e)))

  /** The name in its registered form, and how the registry resolves it. */
  const lookUp = async (input: string) => {
    const tag = normalizeTag(input)
    if (!tag) throw new WalletError("name.invalid", `"${input}" is not a name`)
    return { tag, resolution: await deps.resolveTag(tag) }
  }

  /** The amount in base units. A screen checks the text first, so a bad one is a bug. */
  const atomic = async (amount: string) => {
    const { decimals } = await token.fetchTokenInformation()
    const fraction = amount.split(".")[1]?.replace(/0+$/, "") ?? ""
    // `parseUnits` rounds a fraction the token cannot hold, which would pay another amount
    // than the screen showed.
    if (!/^\d+(\.\d+)?$/.test(amount) || fraction.length > decimals)
      throw new WalletError("invariant", `"${amount}" is not an amount of the token`)
    const units = parseUnits(amount, decimals)
    if (units <= 0n) throw new WalletError("invariant", "a payment needs an amount above zero")
    return units
  }

  /** The web wallet's limit per send: the published dollar limit, at $1 a token. */
  const withinSendLimit = async (units: bigint) => {
    const { decimals } = await token.fetchTokenInformation()
    if (checkPublicLimit(units, decimals, NOMINAL_USD_VALUATION) !== "over") return units
    throw new WalletError(
      "send.overLimit",
      `${formatUnits(units, decimals)} is over the $${PUBLIC_TX_LIMIT_USD} limit per send`,
    )
  }

  /**
   * Paying someone makes them a contact, as the web wallet's send does. Someone not yet one is
   * filed before the send, so its row shows their name, and added once the send is in a block. A
   * send that never reached the node takes back the row it filed.
   */
  const filePayee = async (tag: string, address: string) => {
    if ((await deps.contacts.all()).some((e) => e.tag === tag && !e.autoAdded)) return undefined
    const contact = { name: tag, tag, address, verified: true }
    const unapproved = { ...contact, autoAdded: true }
    const filed = (await deps.contacts.addOrMergeContact(unapproved)) === unapproved
    return {
      approve: () => deps.contacts.addEntry(contact),
      takeBack: async () => {
        if (filed) await deps.contacts.removeEntry({ address })
      },
    }
  }

  return {
    async findTag(query) {
      const { tag, resolution } = await lookUp(query.tag)
      if (resolution.status === "resolved")
        return { tag, payable: true, address: resolution.l2Address }
      return {
        tag,
        payable: false,
        ...(resolution.status === "staleRollup" && { reason: "notUpgraded" as const }),
      }
    },

    async send({ amount, tag, note, requestId, requesterPin }, op) {
      // A refused payee or amount answers at once, without waiting for the fee rail or the TEE signer,
      // and before the passkey is asked.
      const [payee, units, resolveSpendMetadata, paying] = await Promise.all([
        lookUp(tag).then(({ tag, resolution }) => {
          const address = payableRecipient(tag, resolution).l2Address
          // The name must still name the account that asked, or the funds go to its new one.
          if (requesterPin && !address.toLowerCase().startsWith(requesterPin.toLowerCase())) {
            throw new WalletError("contact.requestMismatch", `@${tag}`, { data: { tag } })
          }
          return { tag, address }
        }),
        atomic(amount).then(withinSendLimit),
        account.makeSpendMetadataResolver(),
        sponsor(),
        deps.prepare(),
      ])
      const filed = await bestEffort("unknown", filePayee(payee.tag, payee.address))
      const recipient = AztecAddress.fromStringUnsafe(payee.address)
      try {
        const { address, symbol, decimals } = await token.fetchTokenInformation()
        await op?.transfer({
          kind: "send",
          payload: {
            networkId: deps.networkId.toLowerCase(),
            token: buildTokenInTxService({
              address,
              symbol,
              decimals,
              rawAmount: units.toString(),
            }),
            amountAtomic: units.toString(),
            to: payee.address,
            toTag: payee.tag,
            ...(note && { memo: note }),
            ...(requestId && { requestId }),
          },
        })
        return await submit(
          paying,
          (onTxHash) =>
            token.sendTokenSponsored(recipient, units.toString(), paying, {
              useRawAmount: true,
              resolveSpendMetadata,
              recipientTag: payee.tag,
              ...(deps.tag && { senderTag: deps.tag }),
              ...(note && { memo: note }),
              ...(requestId && { requestId }),
              ...(op && { operationId: op.operationId }),
              onTxHash,
              silent: true,
            }),
          filed?.approve,
        )
      } catch (e) {
        if (filed) await bestEffort("unknown", filed.takeBack())
        throw e
      }
    },

    voucherAvailable: () => deps.voucherAvailable(),

    async createPaylink({ amount, note, voucher }, operationId) {
      const [service, units, block, paying, gift] = await Promise.all([
        deps.paylinks(),
        atomic(amount),
        node.getBlockData("latest"),
        sponsor(),
        // A link matters more than the gift riding it: a voucher rail that cannot be read since
        // the sheet asked costs the claimer a cash-out, not the account its link.
        voucher ? bestEffort("unknown", deps.voucherRail()) : undefined,
      ])
      if (!block) throw new WalletError("wallet.notReady", "the node has no block")
      let link: PaylinkParams | undefined
      const sent = await submit(paying, (onTxHash) =>
        service.createSponsoredPaylink(
          {
            amount: units,
            token: token.tokenAddress,
            window: paylinkWindows(
              BigInt(block.header.globalVariables.timestamp),
              CLAIM_WINDOW_SECONDS,
              PAYLINK_GRACE_PERIOD_SECONDS,
            ),
            masterSecret: deps.msk,
            ...(note && { memo: note }),
            ...(deps.tag && { senderTag: deps.tag }),
            ...(gift && { voucher: { railId: gift.railId } }),
          },
          paying,
          {
            ...(operationId && { operationId }),
            onPrepared: (prepared) => {
              link = prepared
            },
            onTxHash,
          },
        ),
      )
      // The create prepares the link before it asks the passkey.
      if (!link) throw new WalletError("invariant", "the paylink's create never prepared it")
      return { ...sent, url: paylinkUrl(deps.linkOrigin, link) }
    },

    async createRequestLink({ amount, note }) {
      // A payer sends to the name the link carries, so an account without one cannot ask.
      if (!deps.tag)
        throw new WalletError("contact.unavailable", "the passkey carries no name to ask for")
      const { address, decimals, symbol } = await token.fetchTokenInformation()
      try {
        const { url } = mintRequestLink({
          requestId: randomCodeRequestId(),
          compact: true,
          requesterTag: deps.tag,
          requesterAddress: from.toString(),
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

/**
 * A sponsored batch's failure in the codes the app words: what the ClaimFPC refused, or a
 * registration the rail cannot gate on yet. Anything else stays as it was.
 */
function sponsorshipFailure(e: unknown): unknown {
  if (e instanceof RegistrationPendingError)
    return new WalletError("sponsorship.registrationPending", e.state.pending, { cause: e })
  const refusal = sponsorshipRefusal(e, true)
  if (!refusal) return e
  return new WalletError(refusal, e instanceof Error ? e.message : String(e), { cause: e })
}
