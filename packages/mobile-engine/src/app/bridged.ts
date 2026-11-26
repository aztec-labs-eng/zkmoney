// The signed-in Session's Stores and payments, as the app reaches them by name.
import { WalletError } from "@obsidion/core/errors"
import { normalizeTag } from "@obsidion/front-core/headless"
import {
  sendToContact,
  type SendSession,
} from "@obsidion/wallet-features/flows/contacts/contactPay"
import {
  createSponsoredLink,
  voucherAvailable,
  type CreateLinkSession,
} from "@obsidion/wallet-features/flows/paylink/sponsoredPaylink"
import type { BridgedActions, BusyWork } from "../protocol"
import type { Bridged } from "./storeBridge"

// ponytail: the app draws no token logo; the wallet token is a dollar.
const WALLET_ASSET = { logo: "", price: 1 }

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
  /** Gives the Session's token what a payment needs and a balance read does not: its TEE signer. */
  prepare(): Promise<unknown>
}

export interface BridgedDeps extends Pick<BridgedSession, "prepare"> {
  /** The account's name, which a payment carries. */
  tag: string
  /** What a link names its rollup by. */
  networkId: string
}

export function bridgedSession(
  session: SendSession & CreateLinkSession,
  deps: BridgedDeps,
): BridgedSession {
  return {
    prepare: deps.prepare,
    stores: { operations: session.operations.view },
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
