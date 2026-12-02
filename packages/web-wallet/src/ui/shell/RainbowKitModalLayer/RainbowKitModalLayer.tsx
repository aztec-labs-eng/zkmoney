import type { ReactNode } from "react"
import { useAccountModal, useChainModal, useConnectModal } from "@rainbow-me/rainbowkit"
import { useStore } from "@obsidion/front-core/react"
import { ModalSuspension } from "../../parts/Modal"
import { useDomEffect } from "../../parts/useDomEffect"
import { Opened } from "../../parts/useScreenFlow"
import type { L1Wallet } from "@obsidion/front-core"

/**
 * RainbowKit's modals over the page's sheets. RainbowKit portals to body, outside the native dialog
 * top layer used by our sheets. It keeps its connect picker in React and offers to open it only
 * once a render has seen the wallet disconnected, so the picker a `connectAnother` asks for opens
 * here, and every change of the picker reaches the L1 wallet.
 */
export function RainbowKitModalLayer({
  l1Wallet,
  children,
}: {
  l1Wallet: L1Wallet
  children: ReactNode
}) {
  const { connectModalOpen, openConnectModal } = useConnectModal()
  const { accountModalOpen } = useAccountModal()
  const { chainModalOpen } = useChainModal()
  const { reopen } = useStore(l1Wallet.view)
  const open = connectModalOpen || accountModalOpen || chainModalOpen
  useDomEffect(() => {
    if (!open) return
    // RainbowKit handles Escape itself. Prevent its default action from cancelling the native
    // sheet restored by that same key event, without stopping RainbowKit's keydown listener.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") event.preventDefault()
    }
    document.addEventListener("keydown", onKeyDown, true)
    return () => document.removeEventListener("keydown", onKeyDown, true)
  }, [open])
  return (
    <>
      <Opened key={`seen-${connectModalOpen}`} fire={() => l1Wallet.pickerSeen(connectModalOpen)} />
      {reopen !== undefined && openConnectModal && !connectModalOpen && (
        <Opened key={`reopen-${reopen}`} fire={openConnectModal} />
      )}
      <ModalSuspension suspended={open}>{children}</ModalSuspension>
    </>
  )
}
