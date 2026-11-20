/** A doubler link's screen: the pot, the side sheet, the flip in the air, and how it landed. */
import { useStore } from "@obsidion/front-core/react"
import type { DoublerLink } from "@obsidion/sdk"
import { Spinner } from "@obsidion/web-ds"
import { useNavigate } from "react-router-dom"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { useScreenFlow } from "../../../ui/useScreenFlow"
import { doublerShareUrl } from "../../shortLinks"
import { doublerAmount, doublerScene, flipLandsAt, playablePot, winPayout } from "../doubler"
import shared from "../doubler.module.css"
import { FlipView } from "../FlipView/FlipView"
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
}: {
  link: DoublerLink
  /** The full link's fragment. */
  fragment: string
  /** A signed-in account is here: a visitor signs up to play. */
  account: boolean
}) {
  const navigate = useNavigate()
  const session = useSession()
  const flow = useScreenFlow({}, () => openDoublerFlow(session, fragment, account))
  const s = useStore(flow.state)
  const read = useStore(session.doubler.snapshot(fragment))
  const now = useStore(session.page.seconds)

  if (read.status === "pending")
    return (
      <div className={styles.status}>
        <Spinner size={20} />
      </div>
    )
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
    const text = fmt(copy.shareText, {
      pot: doublerAmount(game.pot),
      payout: doublerAmount(winPayout(game.pot, config)),
    })
    void shareDoublerLink({ title: copy.title, text, url })
  }
  const revealed = s.revealed?.flip === snapshot.pending?.flip ? s.revealed : undefined
  const playPot = playablePot(snapshot, revealed)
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
  return (
    <>
      <PotView
        scene={scene}
        pot={game.pot}
        config={config}
        now={now}
        revealed={revealed}
        playPot={playPot}
        onPlay={() => (!account ? navigate("/") : playPot !== undefined && flow.openSheet(playPot))}
        onShowFlip={flow.showFlip}
      />
      <HistorySection fragment={fragment} flips={game.flips} />
      {account && <TreasurySection fragment={fragment} game={game} config={config} />}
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
