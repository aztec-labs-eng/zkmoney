/** A Long shot link's screen: the arena and stake/odds ticket, the shot sheet, the shot in flight, and how it landed. */
import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { parseEscrowAmount } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import type { LongShotLink } from "@obsidion/sdk"
import { Spinner } from "@obsidion/web-ds"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { multipleFigure, parseAmount } from "../../../ui/format"
import { useScreenFlow } from "../../../ui/useScreenFlow"
import { shareDoublerLink } from "../../doubler/doublerShare"
import { longShotShareUrl } from "../../shortLinks"
import {
  clampStake,
  defaultMultiple,
  defaultStake,
  longestShot,
  longShotAmount,
  longShotScene,
  playablePot,
  shotLandsAt,
  shotPrize,
  shotStake,
  stakeMaxMultiple,
} from "../longShot"
import shared from "../longShot.module.css"
import { LongShotPot } from "../LongShotPot/LongShotPot"
import { LongShotTreasury } from "../LongShotTreasury/LongShotTreasury"
import oddsCopy from "../OddsPicker/OddsPicker.copy"
import { ShotHistory } from "../ShotHistory/ShotHistory"
import { ShotResult } from "../ShotResult/ShotResult"
import { ShotSheet } from "../ShotSheet/ShotSheet"
import { ShotView } from "../ShotView/ShotView"
import copy from "./LongShotScreen.copy"
import styles from "./LongShotScreen.module.css"
import { openLongShotFlow } from "./longShotFlow"

/** Parses a typed stake string into atomic units; 0n for blank or invalid input. */
function atomicOf(text: string): bigint {
  const value = parseAmount(text)
  return Number.isFinite(value) && value > 0 ? parseEscrowAmount(text, DEFAULT_DECIMALS).atomic : 0n
}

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
  const [pickedStake, setPickedStake] = useState<bigint>()
  const [stakeText, setStakeText] = useState<string>()
  const [pickedMultiple, setPickedMultiple] = useState<number>()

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
  const stake = clampStake(pickedStake ?? defaultStake(shownPot, config), shownPot, config)
  const typedAtomic = stakeText !== undefined ? atomicOf(stakeText) : undefined
  const stakeError =
    stakeText === undefined
      ? undefined
      : typedAtomic === 0n || (typedAtomic !== undefined && typedAtomic < config.minStake)
      ? fmt(oddsCopy.stakeMinError, { min: longShotAmount(config.minStake) })
      : typedAtomic !== undefined && typedAtomic > shownPot
      ? fmt(oddsCopy.stakeMaxError, { pot: longShotAmount(shownPot) })
      : undefined
  const maxForStake = stakeMaxMultiple(shownPot, stake)
  const multiple = Math.max(
    2,
    Math.min(pickedMultiple ?? defaultMultiple(shownPot, stake), maxForStake),
  )
  const prize = shotPrize(shownPot, stake, multiple)

  const handleStakeText = (raw: string) => {
    setStakeText(raw)
    const atomic = atomicOf(raw)
    if (atomic >= config.minStake && atomic <= shownPot) setPickedStake(atomic)
  }

  const handlePickStake = (amount: bigint) => {
    setPickedStake(amount)
    setStakeText(undefined)
  }

  const handlePickMultiple = (m: number) => {
    setPickedMultiple(m)
    if (m > stakeMaxMultiple(shownPot, stake)) {
      setPickedStake(shotStake(shownPot, m, config))
      setStakeText(undefined)
    }
  }

  const again = () => {
    flow.showPot()
    if (playPot !== undefined && !stakeError) flow.openSheet(playPot, stake, prize)
  }

  if (s.view === "result" && s.outcome)
    return (
      <ShotResult
        outcome={s.outcome}
        config={config}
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
    <div className={styles.arena}>
      <LongShotPot
        scene={longShotScene(snapshot, now)}
        pot={shownPot}
        pending={pending}
        config={config}
        now={now}
        revealed={revealed}
        playable={playPot !== undefined}
        stake={stake}
        stakeText={stakeText}
        stakeError={stakeError}
        prize={prize}
        multiple={multiple}
        onStakeText={handleStakeText}
        onPickStake={handlePickStake}
        onPickMultiple={handlePickMultiple}
        onSlideMultiple={setPickedMultiple}
        onPlay={() =>
          !account
            ? navigate("/")
            : playPot !== undefined && !stakeError && flow.openSheet(playPot, stake, prize)
        }
        onShowShot={flow.showShot}
      />
      <div className={styles.below}>
        <ShotHistory fragment={fragment} bets={game.bets} />
        {account && <LongShotTreasury fragment={fragment} game={game} config={config} />}
      </div>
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
    </div>
  )
}
