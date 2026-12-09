/**
 * A game this account opened: its treasury beside the live pot, withdrawing from it, and closing an idle pot. Any
 * signed-in visitor may settle a lost flip on a pot nobody can play, as the game lets anyone settle.
 */
import { useState, type ReactNode } from "react"
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { parseEscrowAmount } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import type { DoublerConfig, DoublerGame } from "@obsidion/sdk"
import {
  ConfirmationSheetDetailRow,
  ConfirmationSheetShell,
  FactBox,
  PrimaryGradientButton,
  TextField,
} from "@obsidion/web-ds"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { decimalInput, parseAmount } from "../../parts/format"
import { Modal } from "../../parts/Modal"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { countdown, doublerAmount, POT_TTL_S } from "../doubler"
import copy from "./TreasurySection.copy"
import styles from "./TreasurySection.module.css"
import { openTreasuryFlow } from "./treasuryFlow"

/** `amount` in atomic units; 0n for anything but a positive amount. */
function atomicOf(amount: string): bigint {
  const value = parseAmount(amount)
  return Number.isFinite(value) && value > 0
    ? parseEscrowAmount(amount, DEFAULT_DECIMALS).atomic
    : 0n
}

export function TreasurySection({
  fragment,
  game,
  config,
  maxTransfer,
  lostFlip,
  playOff,
  chainNow,
}: {
  /** The full link's fragment. */
  fragment: string
  game: DoublerGame
  config: DoublerConfig
  /** The most the token moves in one transfer: a bigger withdrawal is taken in parts. */
  maxTransfer: bigint | undefined
  /** The pending flip's round is out and it lost: only a settle, or the next bet, moves the game on. */
  lostFlip: boolean
  /** Nobody can play the pot, so no next bet will settle a lost flip. */
  playOff: boolean
  /** The chain's clock at the last read, ms: the pot's time to live runs on it. */
  chainNow: number
}) {
  const session = useSession()
  const address = useStore(session.identity, (s) => s.value?.address)
  const flow = useScreenFlow({}, () => openTreasuryFlow(session, fragment))
  const s = useStore(flow.state)
  const [amount, setAmount] = useState("")
  if (!address) return null
  const admin = config.admin.toString().toLowerCase() === address.toLowerCase()
  if (!admin && !(lostFlip && playOff)) return null

  const atomic = atomicOf(amount)
  const over = atomic > game.treasury
  const overCap = maxTransfer !== undefined && atomic > maxTransfer
  const canWithdraw = atomic > 0n && !over && !overCap && !s.withdrawing
  const withdraw = () => canWithdraw && void flow.withdraw(atomic)
  const open = () => {
    const most =
      maxTransfer !== undefined && maxTransfer < game.treasury ? maxTransfer : game.treasury
    setAmount(formatUnits(most, DEFAULT_DECIMALS))
    flow.openSheet()
  }
  const close = s.withdrawing ? undefined : flow.closeSheet
  // The house's pot, with no flip on it, moves into the treasury once nobody has played it for its time to live.
  const retireAt =
    game.stake === 0n && game.pot > 0n && game.holder.isZero()
      ? Number(game.openedAt + POT_TTL_S) * 1000
      : undefined
  let closing: ReactNode
  if (lostFlip)
    closing = (
      <>
        <p className={styles.note}>{copy.settleNote}</p>
        <PrimaryGradientButton
          title={copy.settle}
          buttonStyle="secondary"
          isLoading={s.closing}
          onClick={() => void flow.settle()}
          testId="doubler-settle"
        />
      </>
    )
  else if (retireAt !== undefined && chainNow >= retireAt)
    closing = (
      <PrimaryGradientButton
        title={fmt(copy.expire, { pot: doublerAmount(game.pot) })}
        buttonStyle="secondary"
        isLoading={s.closing}
        onClick={() => void flow.expire()}
        testId="doubler-expire"
      />
    )
  else if (retireAt !== undefined)
    closing = (
      <p className={styles.note} data-testid="doubler-expire-wait">
        {fmt(copy.expireWait, {
          pot: doublerAmount(game.pot),
          time: countdown(retireAt - chainNow),
        })}
      </p>
    )

  return (
    <section className={styles.section} data-testid="doubler-treasury">
      {admin && (
        <>
          <span className={styles.title}>{copy.title}</span>
          <FactBox
            facts={[
              { label: copy.treasury, value: doublerAmount(game.treasury) },
              { label: copy.pot, value: doublerAmount(game.pot) },
            ]}
          />
          <PrimaryGradientButton
            title={copy.withdraw}
            buttonStyle="secondary"
            isDisabled={game.treasury === 0n}
            onClick={open}
            testId="doubler-withdraw"
          />
        </>
      )}
      {closing && (
        <div className={styles.close} data-testid="doubler-close">
          <span className={styles.title}>{copy.close}</span>
          {closing}
          {s.closeError && (
            <div className={styles.error}>{errorMessage(new WalletError(s.closeError))}</div>
          )}
        </div>
      )}
      {s.sheet && (
        <Modal variant="bare" label={copy.sheetTitle} onClose={close}>
          <ConfirmationSheetShell
            title={copy.sheetTitle}
            onClose={close}
            primaryAction={
              <PrimaryGradientButton
                title={fmt(copy.withdrawFor, { amount: doublerAmount(atomic) })}
                isDisabled={!canWithdraw && !s.withdrawing}
                isLoading={s.withdrawing}
                onClick={withdraw}
                testId="doubler-withdraw-confirm"
              />
            }
          >
            <TextField
              label={copy.amount}
              inputMode="decimal"
              value={amount}
              onChange={(v) => setAmount(decimalInput(v))}
              onSubmit={withdraw}
              error={
                over
                  ? copy.overTreasury
                  : overCap && maxTransfer !== undefined
                  ? fmt(copy.overCap, { cap: doublerAmount(maxTransfer) })
                  : undefined
              }
            />
            <div>
              <ConfirmationSheetDetailRow
                label={copy.treasury}
                value={doublerAmount(game.treasury)}
              />
              <ConfirmationSheetDetailRow label={copy.pot} value={doublerAmount(game.pot)} />
            </div>
            <p className={styles.note}>{copy.note}</p>
            {s.error && (
              <div className={styles.error}>{errorMessage(new WalletError(s.error))}</div>
            )}
          </ConfirmationSheetShell>
        </Modal>
      )}
    </section>
  )
}
