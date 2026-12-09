import { useState } from "react"
import { parseUnits } from "viem"
import { DEFAULT_DECIMALS, WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { useStore } from "@obsidion/front-core/react"
import type { Card, CardPage } from "@obsidion/front-core"
import type { CardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import { useCardVault } from "@obsidion/wallet-features/flows/card/useCard"
import { vaultFigures } from "@obsidion/wallet-features/card/cardView"
import { fmt } from "@obsidion/wallet-features/fmt"
import copy from "@obsidion/wallet-features/card/card.copy"
import { errorMessage } from "../../../errors/catalog"
import { useSession } from "../../../session/session"
import { CoinIcon } from "../../parts/CoinIcon/CoinIcon"
import { AmountStep } from "../../parts/flow/AmountStep/AmountStep"
import { Modal } from "../../parts/Modal"
import styles from "../card.module.css"

/** A typed amount in the wallet token's base units; undefined until it reads as one above zero. */
function atomicOf(text: string): bigint | undefined {
  if (!/^\d+(\.\d{0,18})?$/.test(text)) return undefined
  const atomic = parseUnits(text, DEFAULT_DECIMALS)
  return atomic > 0n ? atomic : undefined
}

/**
 * A move between the primary balance and the card's vault: `deposit` adds funds to the card, and
 * `withdraw` takes them back. Savings and Ethereum funds take their own flows to the balance first.
 */
export function CardFundsModal({
  card,
  flow,
  current,
  direction,
  onClose,
}: {
  card: CardPage
  flow: CardFlow
  current: Card
  direction: "deposit" | "withdraw"
  onClose: () => void
}) {
  const s = useStore(flow.state)
  const balance = useStore(useSession().balances.view)
  const read = useCardVault(card, current.cardId)
  const vault = read.status === "ready" ? read.value : undefined
  const [amount, setAmount] = useState("")
  const atomic = atomicOf(amount)
  const primary = balance.main?.atomic ?? 0n
  // A withdrawal moves only `available`: the card credit of refunds stays for card purchases.
  const inVault = vault?.set ? vault.available : 0n
  const credit = vault?.set && direction === "deposit" ? vault.cardCredit : 0n
  const source = direction === "deposit" ? primary : inVault
  const over = atomic !== undefined && atomic > source
  const usd = (value: bigint) => vaultFigures({ available: value, held: 0n }).available
  const coin = <CoinIcon token={{ symbol: WALLET_TOKEN_SYMBOL }} size={32} />
  const balanceSide = { who: copy.addFunds.from, figure: usd(primary) }
  const vaultSide = {
    who: fmt(copy.addFunds.to, { last4: current.last4 }),
    figure: fmt(copy.addFunds.vaultBalance, { amount: usd(inVault + credit) }),
  }
  const [from, to] = direction === "deposit" ? [balanceSide, vaultSide] : [vaultSide, balanceSide]
  const task = direction
  const busy = s.busy === task
  // The flow runs one command at a time: while a lock or another move is out, this form waits.
  const blocked = s.busy !== undefined && !busy
  const submit = async () => {
    if (atomic === undefined) return
    const moved = await (direction === "deposit"
      ? flow.deposit(current.cardId, atomic)
      : flow.withdraw(current.cardId, atomic))
    if (moved) onClose()
  }
  return (
    <Modal
      variant="bare"
      label={copy.addFunds.title}
      className="ww-deposit-sheet"
      onClose={busy ? undefined : onClose}
    >
      <div data-testid="card-funds" data-direction={direction}>
        <AmountStep
          title={direction === "deposit" ? copy.addFunds.title : copy.view.withdraw}
          send={{
            who: from.who,
            value: amount,
            onChange: setAmount,
            note: from.figure,
            asset: { icon: coin, symbol: WALLET_TOKEN_SYMBOL, detail: from.figure },
          }}
          receive={{
            who: to.who,
            value: amount,
            fee: "none",
            asset: { icon: coin, symbol: WALLET_TOKEN_SYMBOL, detail: to.figure },
          }}
          errors={[
            ...(over ? [copy.addFunds.over] : []),
            ...(s.failure?.task === task ? [errorMessage(s.failure.error)] : []),
          ]}
          notices={
            direction === "deposit" && <p className={styles.small}>{copy.addFunds.routes}</p>
          }
          button={{
            title:
              direction === "withdraw"
                ? copy.view.withdraw
                : atomic === undefined
                ? copy.addFunds.addEmpty
                : fmt(copy.addFunds.add, { amount: usd(atomic) }),
            disabled: atomic === undefined || over || blocked,
            loading: busy,
            onClick: () => void submit(),
            testId: "card-funds-submit",
          }}
        />
        {direction === "deposit" && (
          <p className={styles.small} style={{ textAlign: "center", marginTop: 12 }}>
            {copy.addFunds.note}
          </p>
        )}
      </div>
    </Modal>
  )
}
