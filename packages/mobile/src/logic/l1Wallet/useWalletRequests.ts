import { useProvider } from "@reown/appkit-react-native"
import { useEffect, useRef } from "react"
import WalletEngine from "../../../modules/wallet-engine"
import { answerWalletRequest } from "./walletRequest"

/** Answers the page's wallet requests through the wallet AppKit connected. */
export function useWalletRequests() {
  const { provider } = useProvider()
  const current = useRef(provider)
  current.current = provider
  useEffect(() => {
    const heard = WalletEngine.addListener("onL1Request", ({ id, body }) => {
      void answerWalletRequest(current.current, body).then((reply) =>
        WalletEngine.answerL1(id, reply),
      )
    })
    return () => heard.remove()
  }, [])
}
