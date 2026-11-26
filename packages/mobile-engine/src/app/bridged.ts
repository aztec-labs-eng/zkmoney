// The signed-in Session's Stores and payments, as the app reaches them by name.
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  derived,
  normalizeTag,
  within,
  type OperationRecord,
  type QueryEntry,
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
import type { BridgedActions, BusyWork, OperationView } from "../protocol"
import type { Bridged } from "./storeBridge"

// ponytail: the app draws no token logo; the wallet token is a dollar.
const WALLET_ASSET = { logo: "", price: 1 }
/** How long a payment waits on the fee read before it leaves the payment to the node. */
export const FEE_READ_MS = 15_000

/**
 * A flow that pays, by the Operation it records. `link` hears a paylink's address once the create
 * names it, before its passkey prompt.
 */
export interface BridgedPayment<K extends BusyWork> {
  flow: string
  run(
    params: BridgedActions[K]["params"],
    link: (url: string) => void,
  ): Promise<BridgedActions[K]["result"]>
}

/** What a Session bridges: its Stores, and the flows that pay, which the engine runs one at a time. */
export interface BridgedSession {
  stores: Pick<Bridged["stores"], "operations">
  payments: { [K in BusyWork]: BridgedPayment<K> }
  /**
   * Readies a payment, before its passkey: refuses it with `sponsorship.feesTooHigh` while network
   * fees are above what the ClaimFPC pays, then gives the Session's token what a payment needs and a
   * balance read does not: its TEE signer.
   */
  prepare(): Promise<unknown>
}

export interface BridgedDeps {
  /** Gives the Session's token its TEE signer. */
  prepare(): Promise<unknown>
  /**
   * Whether network fees are above what the ClaimFPC pays, from front-core's `highFees`. While they
   * are, the node refuses every payment the ClaimFPC pays.
   */
  feesTooHigh: QueryEntry<boolean>
  /** The account's name, which a payment carries. */
  tag: string
  /** What a link names its rollup by. */
  networkId: string
}

/** An Operation's fields that the app reads. */
const operationView = (r: OperationRecord): OperationView => ({
  operationId: r.operationId,
  flow: r.flow,
  state: r.state,
  startedAt: r.startedAt,
  ...(r.txHash && { txHash: r.txHash }),
  ...(r.failure && { failure: { code: r.failure.code } }),
  ...(r.endedAt !== undefined && { endedAt: r.endedAt }),
})

export function bridgedSession(
  session: SendSession & CreateLinkSession,
  deps: BridgedDeps,
): BridgedSession {
  return {
    async prepare() {
      // The node would refuse it after the passkey and the proof. A failed or slow read lets the node
      // decide.
      deps.feesTooHigh.refresh()
      const above = within(deps.feesTooHigh.read(), "network fees", { ms: FEE_READ_MS })
      if (await bestEffort("unknown", above))
        throw new WalletError(
          "sponsorship.feesTooHigh",
          "network fees are above the ClaimFPC's cap",
        )
      return deps.prepare()
    },
    // ponytail: every listed Operation the Session keeps crosses on each change; bridge only recent
    // ones if a long history makes the message slow.
    stores: {
      operations: derived([session.operations.view], ({ records, loaded, failed }) => ({
        records: records.filter((r) => !r.background).map(operationView),
        loaded,
        failed,
      })),
    },
    payments: {
      send: {
        flow: "send",
        async run({ tag, amount, note }) {
          const payee = normalizeTag(tag)
          if (!payee) throw new WalletError("name.invalid", `"${tag}" is not a name`)
          return sendToContact(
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
        },
      },
      createPaylink: {
        flow: "paylink-create",
        async run({ amount, note }, link) {
          const linkDeps = { rollupAddress: deps.networkId, session }
          // As the web's review sheet: the link carries a voucher whenever the allowance covers one.
          const made = await createSponsoredLink(linkDeps, amount, undefined, {
            ...(note && { memo: note }),
            senderTag: deps.tag,
            onLink: (named) => link(named.url),
            voucher: await voucherAvailable(linkDeps),
          })
          return { txHash: made.txHash, url: made.url }
        },
      },
    },
  }
}
