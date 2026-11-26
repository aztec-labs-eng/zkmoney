// The signed-in Session's Stores and flows, as the app reaches them by name.
import { WalletError } from "@obsidion/core/errors"
import { normalizeTag } from "@obsidion/front-core/headless"
import {
  sendToContact,
  type SendSession,
} from "@obsidion/wallet-features/flows/contacts/contactPay"
import type { Bridged } from "./storeBridge"

// ponytail: the app draws no token logo; the wallet token is a dollar.
const WALLET_ASSET = { logo: "", price: 1 }

export interface BridgedDeps {
  /** Connects the Session's TEE co-signer, which a payment needs and a balance read does not. */
  prepare(): Promise<unknown>
  /** The account's name, which a payment carries. */
  tag: string
}

export function bridgedSession(session: SendSession, deps: BridgedDeps): Bridged {
  return {
    stores: {
      operations: session.operations.view,
      running: session.operations.running,
    },
    actions: {
      async sendToContact({ tag, amount, note }) {
        const payee = normalizeTag(tag)
        if (!payee) throw new WalletError("name.invalid", `"${tag}" is not a name`)
        // One payment at a time, also one an earlier page left running.
        if (session.operations.running.get().some((r) => !r.background))
          throw new WalletError("operation.running")
        await deps.prepare()
        return sendToContact(
          session,
          {
            tag: payee,
            senderTag: deps.tag,
            amountDisplay: amount,
            ...(note && { note }),
            saveContact: true,
            walletAsset: WALLET_ASSET,
          },
          () => {},
        )
      },
    },
  }
}
