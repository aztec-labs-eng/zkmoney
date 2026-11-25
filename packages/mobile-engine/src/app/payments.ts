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
  mintRequestLink,
  normalizeTag,
  paylinkWindows,
  randomCodeRequestId,
  RequestLinkMintError,
  TxInFlightError,
  type Operations,
  type RegistryTagResolution,
} from "@obsidion/front-core/headless"
import {
  sendToContact,
  type SendSession,
} from "@obsidion/wallet-features/flows/contacts/contactPay"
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
import type { FoundTag, Payment, Sent, TagQuery } from "../protocol"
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
  token: Pick<TokenService, "fetchTokenInformation" | "tokenAddress">
  /** The account's Session, which a payment to a name runs in. */
  session: SendSession
  /** Gives the Session's token what a send needs and a balance read does not: its TEE signer. */
  prepare(): Promise<unknown>
  /** The SponsorFPC's address, once the PXE holds the contract. */
  sponsor(): Promise<AztecAddress>
  paylinks(): Promise<Pick<PaylinkService, "createPaylinkContract" | "computeCommitmentHash">>
  /** Reads the account a name in its registered form is registered to. */
  resolveTag(tag: string): Promise<RegistryTagResolution>
  /** What the page's polls wait on. */
  pace: Pick<Pace, "wait">
  msk: Fr
  /** The account's name, which a payment carries and a request link asks for. */
  tag: string
  network: Network
  /** What a request link names its rollup by. */
  networkId: string
  /** The web wallet a link opens in. */
  linkOrigin: string
  now: () => number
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
   * Reads `txHash`'s receipt on the page's cadence, with no time limit, until it says how the
   * transaction ended. An expired transaction leaves the node's pool, which reads as dropped.
   */
  watch(txHash: string): Promise<Ending>
}

// ponytail: the app draws no token logo; the wallet token is a dollar.
const WALLET_ASSET = { logo: "", price: 1 }

/** The hash a send's Operation saved, before the node took the transaction. */
const savedHash = (operations: Pick<Operations, "view" | "live">, ended: Promise<unknown>) =>
  new Promise<string>((resolve) => {
    const before = operations.live.get()
    const off = operations.view.subscribe(() => {
      const live = operations.live.get()
      const { txHash } =
        operations.view
          .get()
          .records.find(
            (r) =>
              !r.background && live.has(r.operationId) && !before.has(r.operationId) && r.txHash,
          ) ?? {}
      if (!txHash) return
      off()
      resolve(txHash)
    })
    void ended.then(off, off)
  })

/** A link's address: the short form when the create announced it, else the whole link. */
export const paylinkUrl = (origin: string, link: PaylinkParams) =>
  `${origin}/link#${
    link.seed ? encodeLinkFragment(LinkKind.Paylink, link.seed) : encodePaylinkInline(link)
  }`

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

  const watch = async (txHash: string): Promise<Ending> => {
    const ended = receiptOf(txHash)
    for (;;) {
      const ending = await ended()
      if (ending) return ending
      await deps.pace.wait(INCLUDED_POLL_MS)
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

  /** The SponsorFPC pays a link for any account, but mainnet's holds no funds to pay with. */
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
      const payee = normalizeTag(tag)
      if (!payee) throw new WalletError("name.invalid", `"${tag}" is not a name`)
      const { session } = deps
      await deps.prepare()
      const sending = sendToContact(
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
      )
      // `included` reports the block, and the race below reports a failure before it.
      let ended = false
      void sending.then(
        () => (ended = true),
        () => (ended = true),
      )
      const txHash = await Promise.race([
        savedHash(session.operations, sending),
        sending.then((sent) => sent.txHash),
      ])
      // The Operation saves the hash before the node has the transaction.
      const taken = async () => {
        const hash = TxHash.fromString(txHash)
        while (!ended) {
          const receipt = await bestEffort("unknown", node.getTxReceipt(hash))
          if (receipt?.isPending() || receipt?.isMined()) return
          await deps.pace.wait(INCLUDED_POLL_MS)
        }
      }
      await Promise.race([
        taken(),
        sending.catch((e) => {
          // Past the submit, the transaction may still land.
          if (!(e instanceof TxInFlightError)) throw e
        }),
      ])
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
          senderTag: deps.tag,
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

    watch,
  }
}
