import { useMemo, useState } from "react"
import { WalletError } from "@obsidion/front-core"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { useSession } from "../../session/session"
import { useOpened } from "../parts/useScreenFlow"
import { readCardEnv, type CardEnv } from "./cardEnv"
import { walletPasskey } from "./walletPasskey"
import type { CardClient } from "@obsidion/card"

export type CardConnection =
  | { kind: "unavailable" }
  | { kind: "connecting" }
  | { kind: "failed"; error: unknown }
  /** `bindError` is set when the Card System could not bind: the chain-only exit still works. */
  | { kind: "ready"; client: CardClient; env: CardEnv; bindError?: unknown }

/**
 * Builds the card client from the open session once the wallet, account, token and enclave signer are up: the real
 * account secret, the real passkey signer and the wallet's own PXE. It then binds the card auth key. The card
 * package loads here, on first use.
 */
export function useCardClient(): CardConnection {
  const session = useSession()
  const env = useMemo(() => readCardEnv(), [])
  const [state, setState] = useState<CardConnection>(
    env ? { kind: "connecting" } : { kind: "unavailable" },
  )
  useOpened(() => {
    if (!env) return
    void (async () => {
      try {
        // The token and the enclave signer build once a route wants assets.
        session.assetsWanted.set(true)
        const [wallet, account, token, teeSigner] = await Promise.all([
          session.wallet.ready(),
          requireService(session.account),
          requireService(session.token),
          session.teeSigner.ready(),
        ])
        const keys = await session.auth.sessionKeys()
        if (!keys) throw new WalletError("wallet.notReady", "The wallet is locked.")
        const { CardClient } = await import("@obsidion/card")
        const address = (x: string) => AztecAddress.fromStringUnsafe(x)
        const p = env.program
        const client = new CardClient({
          chain: {
            wallet,
            account,
            tokenContract: await token.getTokenContract(),
            teeSigner,
            program: {
              token: address(p.token),
              registry: address(p.registry),
              pca: address(p.pca),
              unitsPerCent: BigInt(p.unitsPerCent),
              maxTransferUnits: BigInt(p.maxTransferUnits),
              ...(p.cardSystemSender ? { cardSystemSender: address(p.cardSystemSender) } : {}),
            },
          },
          baseUrl: env.apiUrl,
          accountSecret: new Fr(keys.secretKey.toBigInt()),
          passkey: await walletPasskey(keys.authProvider),
        })
        // A Card System outage must not hide the independent withdrawal, which needs no service.
        const bindError = await client.bind().then(
          () => undefined,
          (error: unknown) => ({ error }),
        )
        setState({
          kind: "ready",
          client,
          env,
          ...(bindError ? { bindError: bindError.error } : {}),
        })
      } catch (error) {
        setState({ kind: "failed", error })
      }
    })()
  })
  return state
}

/** A visitor's session has no account or token. */
function requireService<T>(service: { ready(): Promise<T> } | null): Promise<T> {
  if (!service) return Promise.reject(new WalletError("wallet.notReady", "no account session"))
  return service.ready()
}
