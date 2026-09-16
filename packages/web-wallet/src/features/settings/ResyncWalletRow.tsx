import { useEffect, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import {
  WalletSyncCoordinator,
  balanceScope,
  getActiveNetworkId,
  useAccountContext,
  useAztecContext,
} from "@obsidion/front-core"
import {
  GradientText,
  Icon,
  PrimaryGradientButton,
  RowChevron,
  SettingsRow,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"
import { showReportableError } from "../../errors/errorModal"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { runUserFlow, userFlowActive } from "../provingGate"
import { resyncWallet } from "./resyncWallet"

/** Router state the dropped-notes notification lands with; opens the confirm sheet on arrival. */
export type ResyncRouterState = { openResync?: boolean } | null

/** "Resync wallet" entry of Settings: the row plus its confirm sheet. */
export function ResyncWalletRow() {
  const location = useLocation()
  const navigate = useNavigate()
  const openFromRoute = !!(location.state as ResyncRouterState)?.openResync
  const [open, setOpen] = useState(openFromRoute)

  useEffect(() => {
    if (!openFromRoute) return
    setOpen(true)
    navigate(".", { replace: true, state: null })
  }, [openFromRoute, navigate])

  return (
    <>
      <SettingsRow
        icon="history-clock"
        label="Resync wallet"
        onClick={() => setOpen(true)}
        trailing={<RowChevron />}
      />
      {open && <ResyncWalletModal onClose={() => setOpen(false)} />}
    </>
  )
}

export function ResyncWalletModal({ onClose }: { onClose: () => void }) {
  const { currentNetwork } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const [working, setWorking] = useState(false)
  // A failure after the sync was quiesced leaves the wallet stale until the page reloads.
  const [failure, setFailure] = useState<string | null>(null)

  const confirm = async () => {
    // The resync stops the chain sync and reloads the page; a proof in flight would be lost. A
    // background proof (the SIPA pool refill) is waited out and kept from starting by running the
    // reset as a user flow.
    if (userFlowActive()) {
      showReportableError(new Error("A user flow is proving"), "settings:resync", {
        title: "Resync unavailable",
        message: "A payment is in progress. Wait for it to finish, then try again.",
      })
      return
    }
    const identity = loadWalletIdentity()
    const networkId = getActiveNetworkId()
    if (!identity || !networkId || !currentNetwork || !obsidionAccount) {
      showReportableError(new Error("Wallet is not fully loaded"), "settings:resync", {
        title: "Resync unavailable",
        message: "The wallet is still loading. Try again in a moment.",
      })
      return
    }
    setWorking(true)
    try {
      await runUserFlow(() =>
        resyncWallet({
          scope: balanceScope(currentNetwork.type, obsidionAccount.getCompleteAddress().toString()),
          networkId,
          accountAddress: identity.address,
        }),
      )
      // The page reloads; nothing to reset here.
    } catch (e) {
      WalletSyncCoordinator.resume()
      setWorking(false)
      setFailure(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <Modal
      variant="bare"
      label="Resync wallet"
      className="ww-modal--create ww-logout"
      onClose={working ? undefined : onClose}
    >
      {!working && (
        <div className="ww-modal__close">
          <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
        </div>
      )}
      <div className="ww-logout__icon">
        <Icon name="history-clock" size={32} color="#fff" />
      </div>
      <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
        Resync wallet?
      </GradientText>
      {failure ? (
        <>
          <p className="ww-resync__body" role="alert">
            Resync failed: {failure} Reload the page to resume syncing, then try again.
          </p>
          <div className="ww-logout__actions">
            <PrimaryGradientButton title="Close" buttonStyle="dark" onClick={onClose} />
            <PrimaryGradientButton
              title="Reload"
              buttonStyle="dark"
              onClick={() => window.location.reload()}
            />
          </div>
        </>
      ) : (
        <>
          <p className="ww-resync__body">
            This rescans your history from the chain. Your passkey, identity and contacts are kept.
            It takes a few minutes, and your balance shows as loading until the sync completes.
          </p>
          <div className="ww-logout__actions">
            <PrimaryGradientButton
              title="Cancel"
              buttonStyle="dark"
              onClick={onClose}
              isDisabled={working}
            />
            <PrimaryGradientButton
              title="Resync"
              buttonStyle="dark"
              onClick={() => void confirm()}
              isLoading={working}
            />
          </div>
        </>
      )}
    </Modal>
  )
}
