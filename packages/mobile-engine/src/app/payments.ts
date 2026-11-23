// What a signed-in account sends: a payment to a name, a paylink and a request link
// (docs/mobile/README.md, "Paying and requesting").
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Gas, GasSettings } from "@aztec-labs/stdlib/gas"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import { TxHash } from "@aztec-labs/stdlib/tx"
import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import type { Pace } from "@obsidion/core/cadence"
import { FEE_MULTIPLIER, Network, PAYLINK_GRACE_PERIOD_SECONDS } from "@obsidion/core/constants"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  isPaylinkAlreadySpentRevert,
  isPaylinkWindowRevert,
  mintRequestLink,
  normalizeTag,
  paylinkWindows,
  randomCodeRequestId,
  recoverSponsoredLinkFlow,
  refundParamsFromRow,
  RequestLinkMintError,
  type Contacts,
  type LinkRecoveryDeps,
  type RecoveryOperation,
  type RegistryTagResolution,
} from "@obsidion/front-core/headless"
import {
  DEFAULT_CONTRACTS,
  encodeLinkFragment,
  encodePaylinkInline,
  getBlockBaseMaxFees,
  LinkKind,
  ObsidionFeeJuicePaymentMethod,
  type ObsidionAccount,
  type PaylinkParams,
  type PaylinkService,
  type TokenService,
} from "@obsidion/sdk"
import { parseUnits } from "viem"
import type { FoundTag, Payment, Sent, TagQuery, TakeBackRefusal } from "../protocol"
import type { Ending, Inclusion } from "./paymentStage"

/** How long a paylink can be claimed, as the web wallet's links. */
const CLAIM_WINDOW_SECONDS = 30n * 86_400n
/** How long a request link asks, as the web wallet's. */
const REQUEST_LASTS_MS = 7 * 86_400_000
const INCLUDED_POLL_MS = 2_000
/** As long as the sdk holds a send for the one before it. */
const INCLUDED_WAIT_MS = 5 * 60_000
/** A node can call a transaction dropped in the moment after it took it. */
const DROPPED_AFTER_MS = 10_000

export interface PaymentsDeps {
  node: AztecNode
  account: Pick<ObsidionAccount, "getAddress" | "makeSpendMetadataResolver">
  /** Main's token. */
  token: Pick<TokenService, "fetchTokenInformation" | "sendToken" | "tokenAddress">
  /** Gives the token what a send needs and a balance read does not: its TEE signer. */
  prepare(): Promise<unknown>
  /** The SponsorFPC's address, once the PXE holds the contract. */
  sponsor(): Promise<AztecAddress>
  paylinks(): Promise<Pick<PaylinkService, "createPaylinkContract" | "computeCommitmentHash">>
  /** Reads the account a name in its registered form is registered to. */
  resolveTag(tag: string): Promise<RegistryTagResolution>
  /** The account's contact book, which a payment adds its payee to. */
  contacts: Pick<Contacts, "all" | "addOrMergeContact" | "addEntry">
  /** What the page's polls wait on. */
  pace: Pick<Pace, "wait">
  msk: Fr
  /** The account's name, which a payment carries and a request link asks for. */
  tag?: string
  network: Network
  /** What a request link names its rollup by. */
  networkId: string
  /** The web wallet a link opens in. */
  linkOrigin: string
  now: () => number
  /**
   * What a take-back of one of the account's links runs with. It connects the TEE signer, and its
   * fee rides the ClaimFPC's registered rail, as the web wallet's take-back does.
   */
  recovery(): Promise<LinkRecoveryDeps>
}

/**
 * What the node took. `included` settles once its transaction is in a block, reverted in one, the
 * node has dropped it, or five minutes passed with none of those, and says which. It never rejects.
 */
export type Paid<T> = T & { included: Promise<Inclusion> }

export interface Payments {
  findTag(query: TagQuery): Promise<FoundTag>
  send(payment: Payment & TagQuery): Promise<Paid<Sent>>
  createPaylink(payment: Payment): Promise<Paid<Sent & { url: string }>>
  createRequestLink(request: Payment): Promise<{ url: string }>
  /**
   * Takes back, as `op`, the link the activity item `id` names: by its funding's hash, so a
   * refund's item names none. It answers once the refund is in a block.
   */
  recoverPaylink(id: string, op: RecoveryOperation): Promise<Paid<Sent>>
  /**
   * Reads `txHash`'s receipt on the page's cadence, with no time limit, until it says how the
   * transaction ended. An expired transaction leaves the node's pool, which reads as dropped.
   */
  watch(txHash: string): Promise<Ending>
}

/** What follows a link's `#`: the short form when the create announced it, else the whole link. */
export const paylinkFragment = (link: PaylinkParams) =>
  link.seed ? encodeLinkFragment(LinkKind.Paylink, link.seed) : encodePaylinkInline(link)

/** A link's address, as it is shared. */
export const paylinkUrl = (origin: string, link: PaylinkParams) =>
  `${origin}/link#${paylinkFragment(link)}`

/** The chain refused a take-back: `code` says why, and nothing was sent. */
export class TakeBackRefusedError extends Error {
  constructor(readonly code: TakeBackRefusal, options: { cause: unknown }) {
    super(code, options)
    this.name = "TakeBackRefusedError"
  }
}

export function openPayments(deps: PaymentsDeps): Payments {
  const { node, account, token } = deps
  const from = account.getAddress()

  /** Reads how `txHash` ended, or nothing while the node's receipt says it has not. */
  const receiptOf = (txHash: string) => {
    const hash = TxHash.fromString(txHash)
    const started = deps.now()
    return async (): Promise<Ending | undefined> => {
      const receipt = await bestEffort("unknown", node.getTxReceipt(hash))
      if (receipt?.isMined()) return receipt.hasExecutionReverted() ? "reverted" : "mined"
      if (receipt?.isDropped() && deps.now() - started > DROPPED_AFTER_MS) return "dropped"
      return undefined
    }
  }

  const included = async (txHash: string): Promise<Inclusion> => {
    const started = deps.now()
    const ended = receiptOf(txHash)
    while (deps.now() - started < INCLUDED_WAIT_MS) {
      const inclusion = await ended()
      if (inclusion) return inclusion
      await deps.pace.wait(INCLUDED_POLL_MS)
    }
    // A page suspended through the wait wakes past it with no read since.
    return (await ended()) ?? "unknown"
  }

  /** The SponsorFPC pays for any account, but mainnet's holds no funds to pay with. */
  const offMainnet = () => {
    if (deps.network === Network.MAINNET)
      throw new WalletError("sponsorship.paused", "nothing pays this page's fees on mainnet")
  }

  const fee = async () => {
    const [address, fees, info] = await Promise.all([
      deps.sponsor(),
      getBlockBaseMaxFees(node),
      node.getNodeInfo(),
    ])
    const settings = GasSettings.fallback({
      maxFeesPerGas: fees.mul(FEE_MULTIPLIER),
      gasLimits: Gas.from(info.txsLimits.gas),
    })
    return new ObsidionFeeJuicePaymentMethod(address, settings)
  }

  /** The name in its registered form, and the account it names on this rollup. */
  const lookUp = async (input: string) => {
    const tag = normalizeTag(input)
    if (!tag) throw new WalletError("name.invalid", `"${input}" is not a name`)
    const found = await deps.resolveTag(tag)
    return { tag, ...(found.status === "resolved" && { address: found.l2Address }) }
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

  /**
   * Paying someone makes them a contact, as the web wallet's send does. Someone not yet one is
   * filed before the send, so its row shows their name, and added once the node takes it.
   */
  const filePayee = async (tag: string, address: string) => {
    if ((await deps.contacts.all()).some((e) => e.tag === tag && !e.autoAdded)) return undefined
    const contact = { name: tag, tag, address, verified: true }
    await deps.contacts.addOrMergeContact({ ...contact, autoAdded: true })
    return () => deps.contacts.addEntry(contact)
  }

  return {
    async findTag({ tag }) {
      const found = await lookUp(tag)
      return {
        tag: found.tag,
        payable: found.address !== undefined,
        ...(found.address && { address: found.address }),
      }
    },

    async send({ amount, tag, note }) {
      offMainnet()
      const [payee, units, resolveSpendMetadata, paymentMethod] = await Promise.all([
        lookUp(tag),
        atomic(amount),
        account.makeSpendMetadataResolver(),
        fee(),
        deps.prepare(),
      ])
      if (!payee.address)
        throw new WalletError("contact.unregistered", `${payee.tag} names no account here`)
      const addPayee = await bestEffort("unknown", filePayee(payee.tag, payee.address))
      const sent = await token.sendToken(
        AztecAddress.fromStringUnsafe(payee.address),
        units.toString(),
        {
          useRawAmount: true,
          resolveSpendMetadata,
          recipientTag: payee.tag,
          ...(deps.tag && { senderTag: deps.tag }),
          ...(note && { memo: note }),
          sendOptions: { from, fee: { paymentMethod } },
          silent: true,
        },
      )
      // `included` reports the block; this promise only needs its rejection heard.
      void bestEffort("tx.failed", sent.txPromise)
      const txHash = await sent.txHash
      if (addPayee) void bestEffort("unknown", addPayee())
      return { txHash, included: included(txHash) }
    },

    async createPaylink({ amount, note }) {
      offMainnet()
      const [service, units, block, resolveSpendMetadata, paymentMethod] = await Promise.all([
        deps.paylinks(),
        atomic(amount),
        node.getBlockData("latest"),
        account.makeSpendMetadataResolver(),
        fee(),
      ])
      if (!block) throw new WalletError("wallet.notReady", "the node has no block")
      const kind = DEFAULT_CONTRACTS.paylinkDirect
      const created = await service.createPaylinkContract(
        {
          amount: units,
          hash: await service.computeCommitmentHash(kind),
          token: token.tokenAddress,
          window: paylinkWindows(
            BigInt(block.header.globalVariables.timestamp),
            CLAIM_WINDOW_SECONDS,
            PAYLINK_GRACE_PERIOD_SECONDS,
          ),
          masterSecret: deps.msk,
          ...(note && { memo: note }),
          ...(deps.tag && { senderTag: deps.tag }),
        },
        kind,
        { resolveSpendMetadata, sendOptions: { from, fee: { paymentMethod } } },
      )
      return {
        txHash: created.txHash,
        url: paylinkUrl(deps.linkOrigin, created),
        included: included(created.txHash),
      }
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

    async recoverPaylink(id, op) {
      const recovery = await deps.recovery()
      const { paylinks } = recovery.links
      const found = (await paylinks.byHash(id)) ?? (await paylinks.get(id))
      const params =
        found && (found.txHash ? found.txHash.toLowerCase() : found.id) === id
          ? await refundParamsFromRow(found)
          : null
      if (!params)
        throw new WalletError("invariant", "the account made no link it can take back as that item")
      try {
        const txHash = await recoverSponsoredLinkFlow(
          op,
          recovery,
          encodePaylinkInline(params),
          params,
        )
        // The refund answers with its receipt, so it is in a block already.
        return { txHash, included: Promise.resolve<Inclusion>("mined") }
      } catch (e) {
        if (isPaylinkAlreadySpentRevert(e))
          throw new TakeBackRefusedError("paylink.claimed", { cause: e })
        if (isPaylinkWindowRevert(e))
          throw new TakeBackRefusedError("paylink.windowClosed", { cause: e })
        throw e
      }
    },

    async watch(txHash) {
      const ended = receiptOf(txHash)
      for (;;) {
        const ending = await ended()
        if (ending) return ending
        await deps.pace.wait(INCLUDED_POLL_MS)
      }
    },
  }
}
