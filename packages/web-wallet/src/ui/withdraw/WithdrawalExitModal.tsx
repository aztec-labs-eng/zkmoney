/**
 * The one exit from a withdrawal the relayer has not released: submit its release yourself, for the
 * message the sheet opened on.
 *
 * The node and the TEE signer come from React context, which is why `selfFinalize` takes them as
 * an argument.
 */
import { useState } from "react"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { RegisteredTeeSigner } from "@obsidion/sdk"
import type { Address } from "viem"
import {
  releaseTarget,
  userReleaseSucceeded,
  withdrawalMessages,
  withdrawalRecipients,
  type ReleaseTarget,
  type WithdrawalRecord,
  NO_SERVICE,
  serviceStatus,
  withdrawKind,
} from "@obsidion/front-core"
import { actionFailed } from "@obsidion/wallet-features/failureCode"
import { truncateMiddle } from "@obsidion/wallet-features/truncateMiddle"
import { useStore } from "@obsidion/front-core/react"
import { ConfirmationSheetDetailRow } from "@obsidion/web-ds"
import { l1ChainFor } from "@obsidion/wallet-features/flows/walletChains"
import { useAnalytics } from "../../lib/analytics"
import type { DemoMode } from "../../dev/demoFlag"
import { isDesktopL1SubmitActive } from "../../platform/desktopBridge"
import { ManualExitSheet } from "./ManualExitSheet"
import {
  finalizeWalletFor,
  releaseAmount,
  selfFinalize,
  type FinalizationBuilder,
} from "@obsidion/wallet-features/flows/withdraw/selfFinalize"
import { useSession } from "../../session/session"
import { fmt } from "../../lib/fmt"
import recovery from "@obsidion/wallet-features/withdraw/withdrawalRecovery.copy"
import copy from "@obsidion/wallet-features/withdraw/WithdrawalExitModal.copy"

/**
 * The dev demo's calldata, which has no node or enclave to derive it from. `import.meta.env.DEV` is
 * a build-time literal, so a production build drops this body and the dynamic import with it.
 */
async function demoFinalizationStub(
  demo: Pick<DemoMode, "active">,
  portal: Address,
  target: ReleaseTarget,
): Promise<FinalizationBuilder | undefined> {
  if (!import.meta.env.DEV || !demo.active()) return undefined
  return (await import("../../dev/demoFinalization")).demoFinalizationBuilder(portal, target)
}

/** Reports a withdrawal the user could not release themselves, as its exit opened or after. */
export function useReleaseFailure(): (e: unknown) => void {
  const { fireEvent } = useAnalytics()
  const { errors } = useSession().page.platform
  return (e) => {
    actionFailed(fireEvent, "withdrawal:self-finalize", e)
    errors.report(e, "withdrawal:finalize", { title: copy.failed })
  }
}

export function WithdrawalExitModal({
  record,
  target: opened,
  deployment,
  onFailed,
  onClose,
}: {
  record: WithdrawalRecord
  /** What `openRelease` chose of a burn of several; a burn of one releases its own message. */
  target?: ReleaseTarget
  /** The deployment and co-signer the burn was made on; Main's when absent. */
  deployment?: () => Promise<{ tuple: OxideEnvTuple; signer: RegisteredTeeSigner }>
  /** The release of `target` failed, other than by the user's own cancel. */
  onFailed?: (target: ReleaseTarget) => void
  onClose: () => void
}) {
  const analytics = useAnalytics()
  // Fixed while the sheet is open: what the user reads here is what they sign for.
  const [target] = useState(() => opened ?? releaseTarget(record))
  // One event per withdrawal, at the first of its messages the user releases.
  const [counts] = useState(() => !withdrawalMessages(record).some(userReleaseSucceeded))
  const amount = releaseAmount(record, target)
  const recipient = record.recipientAlias ?? truncateMiddle(record.recipient, 12)
  const { release, viaEscrow } = withdrawalRecipients(record)
  const swap = viaEscrow ? record.swapOutput : undefined
  const releasedTo = viaEscrow ? truncateMiddle(release, 12) : recipient
  const report = useReleaseFailure()
  const session = useSession()
  const { config } = session.page
  const walletBuilt = useStore(session.wallet, serviceStatus) === "ready"
  const unlocked = useStore(session.account ?? NO_SERVICE, serviceStatus) === "ready"
  const signerBuilt = useStore(session.teeSigner, serviceStatus) === "ready"
  const bridgeMode = isDesktopL1SubmitActive()

  return (
    <ManualExitSheet
      label={recovery.label}
      title={recovery.title}
      doneTitle={recovery.doneTitle}
      explainer={
        <>
          {record.source === "paylink" ? copy.paylinkLead : copy.walletLead}
          {swap ? copy.swapExplainer : bridgeMode ? copy.desktopExplainer : copy.explainer}
        </>
      }
      facts={
        <>
          <ConfirmationSheetDetailRow label={recovery.amount} value={amount} />
          <ConfirmationSheetDetailRow
            label={swap ? copy.releasedTo : recovery.recipient}
            value={releasedTo}
          />
          {swap && (
            <ConfirmationSheetDetailRow
              label={copy.swappedTo}
              value={fmt(copy.swappedFor, { swap, recipient })}
            />
          )}
          <ConfirmationSheetDetailRow
            label={recovery.network}
            value={l1ChainFor(config.l1ChainId).name}
          />
        </>
      }
      buttonTitle={copy.button}
      run={async ({ from, onHelperOpened, onStage }) => {
        // Null when the session is locked or still connecting; `selfFinalize` refuses it, except in
        // the dev demo, whose stubbed builder needs no wallet at all.
        const own = deployment ? await deployment() : undefined
        const wallet = await finalizeWalletFor(
          session,
          record,
          target,
          { wallet: walletBuilt, account: unlocked, signer: signerBuilt },
          own,
        )
        return await selfFinalize(record, target, wallet, {
          tuple: own?.tuple,
          session,
          from,
          onHelperOpened,
          onStage,
          stubBuilder: (portal, message) =>
            demoFinalizationStub(session.page.demo, portal, message),
        })
      }}
      onSent={(duration_ms) => {
        if (!counts) return
        // Timing only — the recipient is as identifying as the withdrawal itself.
        analytics.fireEvent("withdrawal_self_finalized", {
          duration_ms,
          kind: withdrawKind(record),
        })
      }}
      onError={(e) => {
        if (target) onFailed?.(target)
        report(e)
      }}
      done={
        swap
          ? fmt(copy.releasedToEscrow, { amount, swap })
          : fmt(recovery.released, { amount, recipient })
      }
      onClose={onClose}
    />
  )
}
