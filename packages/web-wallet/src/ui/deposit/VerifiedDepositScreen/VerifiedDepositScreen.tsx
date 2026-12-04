import { useState } from "react"
import type { Address } from "viem"
import { useStore } from "@obsidion/front-core/react"
import depositCopy from "@obsidion/wallet-features/deposit/DepositScreen/DepositScreen.copy"
import { buildErc20TransferUriWithoutAmount } from "@obsidion/wallet-features/eip681"
import {
  openDepositScreenFlow,
  type DepositScreenInputs,
} from "@obsidion/wallet-features/flows/deposit/depositScreenFlow"
import { depositScreenStart } from "@obsidion/wallet-features/flows/deposit/depositScreenTransition"
import {
  selectVerifiedLimitFigure,
  selectVerifiedLimitLine,
  selectVerifiedProblem,
  selectVerifiedTerms,
  selectVerifiedWaiting,
} from "@obsidion/wallet-features/flows/deposit/depositScreenView"
import { useDepositArrivalMinutes } from "@obsidion/wallet-features/flows/deposit/useDepositArrivalMinutes"
import {
  useVerifiedDeposit,
  type VerifiedDeposit,
} from "@obsidion/wallet-features/flows/deposit/useVerifiedDeposit"
import { selectVerifiedReady } from "@obsidion/wallet-features/flows/deposit/verifiedReady"
import { useDepositWatch } from "@obsidion/wallet-features/flows/sipa/useDepositWatch"
import { useDemoMode } from "../../../dev/demoFlag"
import { useSession } from "../../../session/session"
import { writeClipboard } from "../../parts/hooks"
import { useScreenFlow } from "../../parts/useScreenFlow"
import {
  DepositAddressSheet,
  type DepositSheetPhase,
} from "../DepositAddressSheet/DepositAddressSheet"
import { DepositCoinModal, DepositTokensStatus } from "../DepositCoinModal/DepositCoinModal"

const none = () => {}

/** The Verified account's deposit: the address of its bridge's one coin, over its home. */
export function VerifiedDepositScreen({
  onClose,
  onOpenActivity,
}: {
  onClose: () => void
  onOpenActivity: () => void
}) {
  const session = useSession()
  const { deposit, failed, retry } = useVerifiedDeposit(session)
  if (deposit)
    return (
      <VerifiedDepositSheet deposit={deposit} onClose={onClose} onOpenActivity={onOpenActivity} />
    )
  return (
    <DepositCoinModal
      title={depositCopy.title}
      status={<DepositTokensStatus failed={failed} onRetry={retry} />}
      onClose={onClose}
    />
  )
}

function VerifiedDepositSheet({
  deposit: { coin, limit },
  onClose,
  onOpenActivity,
}: {
  deposit: VerifiedDeposit
  onClose: () => void
  onOpenActivity: () => void
}) {
  const session = useSession()
  const demoMode = useDemoMode()
  const { l1Chain, l1ChainId } = session.page.config
  const [refreshing, setRefreshing] = useState(false)
  const screenInputs = {} as DepositScreenInputs
  const steps = useScreenFlow(screenInputs, (latest) =>
    openDepositScreenFlow(
      {
        l1Wallet: session.page.l1Wallet,
        platform: session.page.platform,
        clock: session.page,
        records: session.sipaDeposits.view,
        passedAt: session.sipaPipeline?.passedAt,
        quotes: session.page.depositQuote,
        identity: session.identity,
        registrations: session.registrations,
        sipaAddresses: null,
        verifiedAddresses: session.sipaAddresses,
        prover: session.page.prover.state,
        holds: session.unresolvedSends.view,
        initial: depositScreenStart(
          { rail: "verified" },
          { picking: "closed", token: coin, now: session.page.now() },
        ),
      },
      latest,
    ),
  )
  Object.assign(screenInputs, {
    clearStart: none,
    bridgeMode: false,
    resume: none,
    // The demo's fake L1 reports a balance for every address, which would read as a send.
    watching: !(import.meta.env.DEV && demoMode.active()),
    decimals: { coin: coin.decimals, settlement: coin.decimals },
    leave: onClose,
  } satisfies DepositScreenInputs)
  const screen = useStore(steps.state)
  const { address } = useStore(steps.handOut.state)
  const { records } = useStore(session.sipaDeposits.view)
  const account = useStore(session.identity, (s) => s.value?.address)
  const now = useStore(session.page.wallClock)
  const watched = useDepositWatch(session, (steps.watched() as Address | undefined) ?? null)
  const arrivalMinutes = useDepositArrivalMinutes(session)
  if (screen.sheet?.kind !== "address") return null
  const terms = selectVerifiedTerms({ records }, address?.address, limit, now)
  const { funded, awaiting } = screen
  const phase: DepositSheetPhase =
    funded != null ? "spotted" : !address ? "creating" : awaiting ? "waiting" : "ready"
  const paymentUri =
    address &&
    buildErc20TransferUriWithoutAmount({
      token: coin.address,
      chainId: l1ChainId,
      to: address.address,
    })

  const refresh = () => {
    if (!address || refreshing) return
    setRefreshing(true)
    watched
      .read()
      .catch((e) => {
        steps.readFailed()
        console.warn("[deposit] balance read failed:", e)
      })
      .finally(() => setRefreshing(false))
  }

  return (
    <DepositAddressSheet
      token={coin}
      chainId={l1ChainId}
      chainName={l1Chain.name}
      phase={phase}
      address={address?.address}
      paymentUri={paymentUri}
      creatingNote={selectVerifiedWaiting(selectVerifiedReady({ records }, account ?? "", now))}
      canCopy={!!address}
      copied={screen.copied}
      onCopy={() =>
        address && void writeClipboard(address.address).then((ok) => ok && steps.copied())
      }
      balance={watched.balance}
      lastReadAt={watched.readAt ?? screen.lastReadAt}
      checking={refreshing}
      onCheck={refresh}
      funded={funded}
      limitNow={selectVerifiedLimitFigure(terms, coin.decimals)}
      arrivalMinutes={arrivalMinutes}
      readError={screen.readError}
      problem={selectVerifiedProblem(funded, terms)}
      limitLabel={selectVerifiedLimitFigure(terms, coin.decimals)}
      onOpenActivity={onOpenActivity}
      ask={
        address && (
          <p className="ww-deposit__ask" data-testid="deposit-verified-limit">
            {selectVerifiedLimitLine(terms, coin.decimals, now)}
          </p>
        )
      }
      onClose={() => steps.shut("address")}
    />
  )
}
