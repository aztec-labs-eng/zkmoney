import { useEffect, useSyncExternalStore } from "react"
import WalletEngine from "../../../modules/wallet-engine"
import { current, sessionProvider, subscribe, walletConnect } from "./walletConnect"
import { answerWalletRequest } from "./walletRequest"

/** Answers the page's wallet requests through the connected wallet. */
export function useWalletRequests() {
  useEffect(() => {
    void walletConnect()
    const heard = WalletEngine.addListener("onL1Request", ({ id, body }) => {
      void sessionProvider()
        .then((provider) => answerWalletRequest(provider, body))
        .then((reply) => WalletEngine.answerL1(id, reply))
    })
    return () => heard.remove()
  }, [])
}

/** The wallet the app is connected to, if any. */
export const useConnectedWallet = () => useSyncExternalStore(subscribe, current)
