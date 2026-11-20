/** A Long shot link's screen: the pot and its odds, the shot sheet, the shot in the air, and how it landed. */
import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { useStore } from "@obsidion/front-core/react"
import type { LongShotLink } from "@obsidion/sdk"
import { Spinner } from "@obsidion/web-ds"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { multipleFigure } from "../../../ui/format"
import { useScreenFlow } from "../../../ui/useScreenFlow"
import { shareDoublerLink } from "../../doubler/doublerShare"
import { longShotShareUrl } from "../../shortLinks"
import {
  defaultMultiple,
  longestShot,
  longShotAmount,
  longShotScene,
  playablePot,
  shotLandsAt,
} from "../longShot"
import shared from "../longShot.module.css"
import { LongShotPot } from "../LongShotPot/LongShotPot"
import { LongShotTreasury } from "../LongShotTreasury/LongShotTreasury"
import { ShotHistory } from "../ShotHistory/ShotHistory"
import { ShotResult } from "../ShotResult/ShotResult"
import { ShotSheet } from "../ShotSheet/ShotSheet"
import { ShotView } from "../ShotView/ShotView"
import copy from "./LongShotScreen.copy"
import styles from "./LongShotScreen.module.css"
import { openLongShotFlow } from "./longShotFlow"

export function LongShotScreen({
  link,
  fragment,
  account,
}: {
  link: LongShotLink
  /** The full link's fragment. */
  fragment: string
  /** A signed-in account is here: a visitor signs up to play. */
  account: boolean
}) {
  const navigate = useNavigate()
  const session = useSession()
  const flow = useScreenFlow({}, () => openLongShotFlow(session, fragment, account))
  const s = useStore(flow.state)
  const read = useStore(session.longShot.snapshot(fragment))
  const now = useStore(session.page.seconds)
  const [picked, setPicked] = useState<number>()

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
  const { game, config, pending } = snapshot
  const url = longShotShareUrl(link.seed, fragment)
  const share = () => {
    const text = fmt(copy.shareText, {
      pot: longShotAmount(game.pot),
      multiple: multipleFigure(Math.floor(longestShot(game.pot, config))),
    })
    void shareDoublerLink({ title: copy.title, text, url })
  }
  const revealed = s.revealed?.bet === pending?.bet ? s.revealed : undefined
  const playPot = playablePot(snapshot, revealed)
  const shownPot = playPot ?? game.pot
  const longest = longestShot(shownPot, config)
  const multiple = Math.max(2, Math.min(picked ?? defaultMultiple(shownPot, config), longest))
  const again = () => {
    flow.showPot()
    if (playPot !== undefined) flow.openSheet(playPot, multiple)
  }

  if (s.view === "result" && s.outcome)
    return (
      <ShotResult
        outcome={s.outcome}
        pot={playPot ?? 0n}
        shareUrl={url}
        onShare={share}
        onAgain={again}
        onClose={flow.showPot}
      />
    )
  if (s.view === "shot" && s.shot)
    return (
      <ShotView
        shot={s.shot}
        config={config}
        landsAt={s.outcome ? undefined : shotLandsAt(snapshot) ?? s.shot.predictedAt}
        now={now}
        landing={s.outcome}
        onLanded={flow.landed}
        onClose={flow.showPot}
      />
    )

  return (
    <>
      <LongShotPot
        scene={longShotScene(snapshot, now)}
        pot={shownPot}
        pending={pending}
        config={config}
        now={now}
        revealed={revealed}
        playable={playPot !== undefined}
        multiple={multiple}
        onPick={setPicked}
        onPlay={() =>
          !account ? navigate("/") : playPot !== undefined && flow.openSheet(playPot, multiple)
        }
        onShowShot={flow.showShot}
      />
      <ShotHistory fragment={fragment} bets={game.bets} />
      {account && <LongShotTreasury fragment={fragment} game={game} config={config} />}
      {s.sheet && s.offered && (
        <ShotSheet
          offered={s.offered}
          config={config}
          paying={s.paying}
          collecting={s.collecting}
          moved={s.moved}
          error={s.error}
          onPlay={() => void flow.play()}
          onAccept={flow.acceptMoved}
          onClose={flow.closeSheet}
        />
      )}
    </>
  )
}
