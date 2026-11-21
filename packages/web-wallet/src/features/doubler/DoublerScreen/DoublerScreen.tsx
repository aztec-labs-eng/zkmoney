/** A doubler link's screen: the pot, the side sheet, the flip in the air, and how it landed. */
import { WalletError } from "@obsidion/core/errors"
import { useStore } from "@obsidion/front-core/react"
import { betWithinTransferCap, type DoublerConfig, type DoublerLink } from "@obsidion/sdk"
import { useNavigate } from "react-router-dom"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { useScreenFlow } from "../../../ui/useScreenFlow"
import { doublerShareUrl } from "../../shortLinks"
import {
  doublerAmount,
  doublerScene,
  flipLandsAt,
  playablePot,
  potHold,
  winPayout,
} from "../doubler"
import sides from "../doubler.copy"
import shared from "../doubler.module.css"
import { FlipView } from "../FlipView/FlipView"
import { GameLoading } from "../GameLoading/GameLoading"
import { PotView } from "../PotView/PotView"
import { HistorySection } from "../HistorySection/HistorySection"
import { ResultView } from "../ResultView/ResultView"
import { SideSheet } from "../SideSheet/SideSheet"
import { TreasurySection } from "../TreasurySection/TreasurySection"
import copy from "./DoublerScreen.copy"
import styles from "./DoublerScreen.module.css"
import { shareDoublerLink } from "../doublerShare"
import { openDoublerFlow } from "./doublerFlow"

export function DoublerScreen({
  link,
  fragment,
  account,
  variant,
}: {
  link: DoublerLink
  /** The full link's fragment. */
  fragment: string
  /** A signed-in account is here: a visitor signs up to play. */
  account: boolean
  /** The game's kind, from its link's class before any read; undefined until known, or for an older class. */
  variant?: DoublerConfig["variant"]
}) {
  const navigate = useNavigate()
  const session = useSession()
  const flow = useScreenFlow({}, () => openDoublerFlow(session, fragment, account))
  const s = useStore(flow.state)
  const read = useStore(session.doubler.snapshot(fragment))
  const now = useStore(session.page.seconds)

  if (read.status === "pending") return <GameLoading variant={variant} />
  // The read polls on, so the game shows once its opening batch lands.
  if (
    read.status === "failed" &&
    read.error instanceof WalletError &&
    read.error.code === "doubler.notOpened"
  )
    return <GameLoading variant={variant} waiting={errorMessage(read.error)} />
  if (read.status === "failed")
    return (
      <div className={styles.status}>
        <p className={shared.muted}>{errorMessage(read.error)}</p>
      </div>
    )

  const snapshot = read.value
  const { game, config } = snapshot
  const url = doublerShareUrl(link.seed, fragment)
  const share = () => {
    const pot = doublerAmount(game.pot)
    const text =
      config.variant === "pot"
        ? fmt(copy.shareTextPot, { pot })
        : fmt(copy.shareText, { pot, payout: doublerAmount(winPayout(game.pot, config)) })
    void shareDoublerLink({ title: sides.names[config.variant], text, url })
  }
  const revealed = s.revealed?.flip === snapshot.pending?.flip ? s.revealed : undefined
  const playPot = playablePot(snapshot, revealed)
  const hold = potHold(snapshot, revealed)
  const withdrawFromResult = () => {
    flow.showPot()
    void flow.withdraw()
  }
  const again = () => {
    flow.showPot()
    if (playPot !== undefined) flow.openSheet(playPot)
  }

  if (s.view === "result" && s.outcome)
    return (
      <ResultView
        outcome={s.outcome}
        pot={playPot ?? 0n}
        shareUrl={url}
        onShare={share}
        onAgain={again}
        onClose={flow.showPot}
        variant={config.variant}
        withdrawing={s.withdrawing}
        onWithdraw={withdrawFromResult}
      />
    )
  if (s.view === "flip" && s.flip)
    return (
      <FlipView
        heads={s.flip.heads}
        proving={s.flip.proving === true}
        landsAt={s.outcome ? undefined : flipLandsAt(snapshot) ?? s.flip.predictedAt}
        now={now}
        landing={s.outcome && { heads: s.outcome.landedHeads }}
        onLanded={flow.landed}
        onClose={flow.showPot}
      />
    )

  const scene = doublerScene(snapshot, now)
  // A win on this pot would pay past the token's transfer limit: play is off, and the limit says why.
  const overCap =
    playPot !== undefined &&
    snapshot.maxTransfer !== undefined &&
    !betWithinTransferCap(playPot, config, snapshot.maxTransfer)
      ? snapshot.maxTransfer
      : undefined
  return (
    <>
      <PotView
        scene={scene}
        pot={game.pot}
        config={config}
        now={now}
        revealed={revealed}
        playPot={playPot}
        hold={hold}
        withdrawing={s.withdrawing}
        withdrawn={s.withdrawn}
        withdrawError={s.withdrawError}
        onWithdraw={() => void flow.withdraw()}
        shareUrl={url}
        overCap={overCap}
        onShare={share}
        onPlay={() => (!account ? navigate("/") : playPot !== undefined && flow.openSheet(playPot))}
        onShowFlip={flow.showFlip}
      />
      <HistorySection fragment={fragment} flips={game.flips} variant={config.variant} />
      {account && (
        <TreasurySection
          fragment={fragment}
          game={game}
          config={config}
          maxTransfer={snapshot.maxTransfer}
          lostFlip={game.stake > 0n && revealed !== undefined && !revealed.playerWon}
          playOff={overCap !== undefined}
          chainNow={snapshot.chainNow}
        />
      )}
      {s.sheet && s.offered !== undefined && (
        <SideSheet
          pot={s.offered}
          heads={s.heads}
          config={config}
          paying={s.paying}
          collecting={s.collecting}
          moved={s.moved}
          error={s.error}
          onPick={flow.pick}
          onPlay={() => void flow.play()}
          onAccept={flow.acceptMoved}
          onClose={flow.closeSheet}
        />
      )}
    </>
  )
}
