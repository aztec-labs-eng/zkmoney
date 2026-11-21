/** A hot potato link's screen: the ticking timer, the growing pot, the price, and grab, settle and collect. */
import { WalletError } from "@obsidion/core/errors"
import { exceedsBalance } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { nextPrice, type HotPotatoLink, type HotPotatoState } from "@obsidion/sdk"
import { PrimaryGradientButton, Spinner } from "@obsidion/web-ds"
import { useNavigate } from "react-router-dom"
import { errorMessage } from "../../../../errors/catalog"
import { fmt } from "../../../../lib/fmt"
import { useSession } from "../../../../session/session"
import { BrandLockup } from "../../../../ui/BrandLockup"
import { useScreenFlow } from "../../../../ui/useScreenFlow"
import { countdown, doublerAmount } from "../../doubler"
import shared from "../../doubler.module.css"
import { shareDoublerLink } from "../../doublerShare"
import {
  holderTakes,
  hotPotatoClock,
  hotPotatoScene,
  hotPotatoShareUrl,
  LAST_SECONDS_MS,
  percentOf,
  type HotPotatoScene,
} from "../hotPotato"
import { GrabHistory } from "../GrabHistory/GrabHistory"
import { PotatoIcon } from "../PotatoIcon/PotatoIcon"
import copy from "./HotPotatoScreen.copy"
import styles from "./HotPotatoScreen.module.css"
import { openHotPotatoFlow, type HotPotatoFlow, type HotPotatoFlowState } from "./hotPotatoFlow"

export function HotPotatoScreen({
  link,
  fragment,
  account,
}: {
  link: HotPotatoLink
  /** The full link's fragment. */
  fragment: string
  /** A signed-in account is here: a visitor signs up to play. */
  account: boolean
}) {
  const session = useSession()
  const flow = useScreenFlow({}, () => openHotPotatoFlow(session, fragment, account))
  const s = useStore(flow.state)
  const read = useStore(session.hotPotato.state(fragment))
  const balance = useStore(session.balances.view)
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

  const potato = read.value
  const { game, config } = potato
  const clock = hotPotatoClock(potato, now)
  const scene = hotPotatoScene(potato, now)
  const left = scene.kind === "ticking" ? scene.endsAt - clock : undefined
  const hot = left !== undefined && left <= LAST_SECONDS_MS
  const overspent = account && balance.readThisSession && exceedsBalance(balance, game.price)
  const payout = doublerAmount(holderTakes(potato))
  const url = hotPotatoShareUrl(link.seed, fragment)
  const share = () =>
    void shareDoublerLink({
      title: copy.title,
      text: fmt(copy.shareText, { pot: doublerAmount(game.pot) }),
      url,
    })

  return (
    <div className={shared.screen}>
      <BrandLockup />
      <div className={shared.hero}>
        <PotatoIcon
          size={112}
          heat={hot ? "hot" : scene.kind === "ticking" || scene.kind === "cold" ? "warm" : "none"}
        />
        <div className={styles.kicker}>{copy.kicker}</div>
        <div className={`${styles.timer} ${hot ? styles.hot : ""}`} data-testid="hot-potato-timer">
          {timerText(scene, potato, clock)}
        </div>
        <div className={styles.line} data-testid="hot-potato-status">
          {sceneLine(scene, payout)}
        </div>
      </div>
      <div className={styles.stats}>
        <Stat label={copy.pot} value={doublerAmount(game.pot)} testId="hot-potato-pot" />
        <Stat label={copy.price} value={doublerAmount(game.price)} testId="hot-potato-price" />
        <Stat label={copy.wins} value={payout} testId="hot-potato-wins" />
      </div>
      {s.moved !== undefined && (
        <div className={styles.notice} data-testid="hot-potato-moved">
          {fmt(copy.moved, { amount: doublerAmount(s.moved) })}
        </div>
      )}
      {s.error && s.error !== "hotPotato.priceMoved" && (
        <div className={styles.error} data-testid="hot-potato-error">
          {s.error !== "unknown"
            ? errorMessage(new WalletError(s.error))
            : errorMessage(s.failure ?? new WalletError(s.error))}
        </div>
      )}
      <Actions
        scene={scene}
        potato={potato}
        s={s}
        flow={flow}
        account={account}
        hot={hot}
        overspent={overspent}
      />
      {(scene.kind === "cold" || scene.kind === "ticking") && (
        <span className={styles.note}>
          {fmt(copy.next, {
            amount: doublerAmount(nextPrice(config, game.price)),
            fee: percentOf(config.feeBps),
          })}
        </span>
      )}
      <PrimaryGradientButton
        title={copy.share}
        leadingIcon="share"
        buttonStyle="secondary"
        onClick={share}
        testId="hot-potato-share-link"
      />
      <GrabHistory fragment={fragment} grabs={game.grabs} over={game.over} />
    </div>
  )
}

function Stat({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div className={styles.stat}>
      <span className={styles.statLabel}>{label}</span>
      <span className={styles.statValue} data-testid={testId}>
        {value}
      </span>
    </div>
  )
}

function timerText(scene: HotPotatoScene, { config }: HotPotatoState, now: number): string {
  if (scene.kind === "ticking") return countdown(scene.endsAt - now)
  if (scene.kind === "cold" || scene.kind === "landing")
    return countdown(Number(config.timer) * 1000)
  return countdown(0)
}

function sceneLine(scene: HotPotatoScene, payout: string): string {
  switch (scene.kind) {
    case "cold":
      return copy.cold
    case "landing":
      return copy.landing
    case "ticking":
      return scene.mine ? fmt(copy.holding, { payout }) : copy.someone
    case "ranOut":
      return fmt(scene.mine ? copy.ranOutMine : copy.ranOutOther, { payout })
    case "settled":
      return fmt(scene.mine ? copy.settledMine : copy.settledOther, { payout })
    case "cancelled":
      return copy.cancelled
  }
}

function Actions({
  scene,
  potato,
  s,
  flow,
  account,
  hot,
  overspent,
}: {
  scene: HotPotatoScene
  potato: HotPotatoState
  s: HotPotatoFlowState
  flow: HotPotatoFlow
  account: boolean
  hot: boolean
  overspent: boolean
}) {
  const navigate = useNavigate()
  const { game, opener } = potato
  if (!account)
    return scene.kind === "settled" || scene.kind === "cancelled" ? null : (
      <PrimaryGradientButton
        title={copy.signIn}
        onClick={() => navigate("/")}
        testId="hot-potato-sign-in"
      />
    )
  const price = doublerAmount(game.price)
  if (scene.kind === "cold" || scene.kind === "ticking" || scene.kind === "landing") {
    const grabbing = s.busy === "grab"
    const holding = scene.kind !== "cold" && scene.mine
    return (
      <div className={styles.actions}>
        <PrimaryGradientButton
          title={
            grabbing
              ? s.proving
                ? copy.proving
                : copy.grabbing
              : scene.kind === "landing"
              ? copy.waitingLanding
              : holding
              ? copy.holdingButton
              : fmt(scene.kind === "cold" ? copy.grabFirst : copy.grab, { amount: price })
          }
          isLoading={grabbing}
          isDisabled={scene.kind === "landing" || holding || overspent || s.busy !== undefined}
          onClick={() => void flow.grab(game.price)}
          testId="hot-potato-grab"
        />
        {overspent && !holding && scene.kind !== "landing" && (
          <span className={styles.error}>{copy.overspent}</span>
        )}
        {hot && !holding && <span className={styles.error}>{copy.lastSeconds}</span>}
        {scene.kind === "cold" && opener && game.pot > 0n && (
          <PrimaryGradientButton
            title={fmt(copy.cancel, { amount: doublerAmount(game.pot) })}
            buttonStyle="secondary"
            isLoading={s.busy === "cancel"}
            isDisabled={s.busy !== undefined}
            onClick={() => void flow.cancel()}
            testId="hot-potato-cancel"
          />
        )}
      </div>
    )
  }
  if (scene.kind === "ranOut")
    return (
      <PrimaryGradientButton
        title={s.busy === "settle" ? copy.settling : copy.settle}
        isLoading={s.busy === "settle"}
        isDisabled={s.busy !== undefined}
        onClick={() => void flow.settle()}
        testId="hot-potato-settle"
      />
    )
  if (scene.kind === "settled" && scene.mine && (scene.winnings > 0n || s.busy === "sweep"))
    return (
      <PrimaryGradientButton
        title={
          s.busy === "sweep"
            ? copy.sweeping
            : fmt(copy.sweep, { amount: doublerAmount(scene.winnings) })
        }
        isLoading={s.busy === "sweep"}
        isDisabled={s.busy !== undefined}
        onClick={() => void flow.sweep()}
        testId="hot-potato-sweep"
      />
    )
  return null
}
