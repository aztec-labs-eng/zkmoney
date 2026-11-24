// What a signed-in account sends: a payment to a name, a paylink and a request link
// (docs/mobile/README.md, "Paying and requesting").
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Gas, GasSettings } from "@aztec-labs/stdlib/gas"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import { FEE_MULTIPLIER, Network, PAYLINK_GRACE_PERIOD_SECONDS } from "@obsidion/core/constants"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  buildTokenInTxService,
  mintRequestLink,
  normalizeTag,
  paylinkWindows,
  randomCodeRequestId,
  RequestLinkMintError,
  type Contacts,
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
import type { OperationHandle } from "@obsidion/wallet-features/operations/operations"
import { CODE_LIFETIME_MS } from "@obsidion/wallet-features/receive/receiveCode"
import { parseUnits } from "viem"
import type { FoundTag, Payment, Sent, TagQuery } from "../protocol"

/** How long a paylink can be claimed, as the web wallet's links. */
const CLAIM_WINDOW_SECONDS = 30n * 86_400n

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
  msk: Fr
  /** The account's name, which a payment carries and a request link asks for. */
  tag?: string
  network: Network
  /** What a request link names its rollup by. */
  networkId: string
  /** The web wallet a link opens in. */
  linkOrigin: string
  now: () => number
}

/**
 * The operation a payment runs as (wallet-features' `runOperation`). It saves the transaction's
 * hash before the node takes it, so a page killed past that point leaves the chain to end it.
 */
export type PaymentOperation = Pick<OperationHandle, "operationId" | "transfer" | "sent">

/** Each payment replies once the node has its transaction. */
export interface Payments {
  findTag(query: TagQuery): Promise<FoundTag>
  send(payment: Payment & TagQuery, op: PaymentOperation): Promise<Sent>
  createPaylink(payment: Payment, op: PaymentOperation): Promise<Sent & { url: string }>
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

    async send({ amount, tag, note }, op) {
      offMainnet()
      const [payee, units, info, resolveSpendMetadata, paymentMethod] = await Promise.all([
        lookUp(tag),
        atomic(amount),
        token.fetchTokenInformation(),
        account.makeSpendMetadataResolver(),
        fee(),
        deps.prepare(),
      ])
      if (!payee.address)
        throw new WalletError("contact.unregistered", `${payee.tag} names no account here`)
      const addPayee = await bestEffort("unknown", filePayee(payee.tag, payee.address))
      const amountAtomic = units.toString()
      // The operation is the send's record, and Activity lists it from here.
      await op.transfer({
        kind: "send",
        payload: {
          networkId: deps.networkId.toLowerCase(),
          token: buildTokenInTxService({ ...info, rawAmount: amountAtomic }),
          amountAtomic,
          to: payee.address,
          toTag: payee.tag,
          ...(note && { memo: note }),
        },
      })
      const sent = await token.sendToken(
        AztecAddress.fromStringUnsafe(payee.address),
        amountAtomic,
        {
          useRawAmount: true,
          resolveSpendMetadata,
          recipientTag: payee.tag,
          ...(deps.tag && { senderTag: deps.tag }),
          ...(note && { memo: note }),
          operationId: op.operationId,
          onTxHash: op.sent,
          sendOptions: { from, fee: { paymentMethod } },
          silent: true,
        },
      )
      // Front-core's receipt pass ends the operation; this promise only needs its rejection heard.
      void bestEffort("tx.failed", sent.txPromise)
      const txHash = await sent.txHash
      if (addPayee) void bestEffort("unknown", addPayee())
      return { txHash }
    },

    async createPaylink({ amount, note }, op) {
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
        {
          resolveSpendMetadata,
          operationId: op.operationId,
          onTxHash: op.sent,
          sendOptions: { from, fee: { paymentMethod } },
        },
      )
      return { txHash: created.txHash, url: paylinkUrl(deps.linkOrigin, created) }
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
          // As long as the web wallet's Receive code asks.
          durationMs: CODE_LIFETIME_MS,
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
