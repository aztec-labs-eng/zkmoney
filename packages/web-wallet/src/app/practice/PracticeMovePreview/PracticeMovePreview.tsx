import { useRef, useState } from "react"
import { parseUnits, formatUnits } from "viem"
import { practiceMoveShares, recordPracticeMove } from "../recordPracticeMove"
import { moveLine } from "../../../features/savings/savingsLine"
import { GradientText, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../../../session/session"
import { AmountStep } from "../../../ui/flow/AmountStep/AmountStep"
import { Modal } from "../../../ui/Modal"
import { MoveReview } from "../../../ui/MoveReview/MoveReview"
import { parseAmount, usd } from "../../../ui/format"
import {
  mainTransferAsset,
  withdrawalReceiveAsset,
} from "../../../features/withdraw/withdrawAssets"
import { OriginTokenIcon } from "../../../ui/CoinIcon/CoinIcon"
import { fmt } from "../../../lib/fmt"
import copy from "./PracticeMovePreview.copy"

export function PracticeMovePreview({
  kind,
  onClose,
  initialAmount = "",
  recipient,
  origin,
  holdingId,
}: {
  kind: keyof typeof copy.routes
  onClose: () => void
  initialAmount?: string
  recipient?: string
  origin?: { name: string; symbol: string }
  holdingId?: string
}) {
  const [amount, setAmount] = useState(initialAmount)
  const [review, setReview] = useState(false)
  const [title, from, target, defaultSource, destination] = copy.routes[kind]
  const source = origin?.name ?? defaultSource
  const to = recipient || target
  const value = parseAmount(amount)
  const session = useSession()
  const main = useStore(session.balances.view).main
  const savings = useStore(session.savingsLine)
  const savingsMove = kind === "savingsIn" || kind === "savingsOut"
  const direction = kind === "savingsIn" ? "in" : "out"
  const holding = savingsMove ? moveLine(savings, direction, holdingId) : undefined
  const price = holding?.price
  const atomic = value > 0 ? parseUnits(amount, price?.assetDecimals ?? 18) : 0n
  const available = kind === "savingsOut" ? holding?.position?.value : main?.atomic
  const overspent = kind !== "deposit" && atomic > (available ?? 0n)
  const locked = useRef(false)
  const [error, setError] = useState("")
  const coin = withdrawalReceiveAsset("DAI")
  const mainAsset = mainTransferAsset()
  const symbol = origin?.symbol ?? price?.shareSymbol ?? coin.symbol
  const shares =
    price && price.sharePrice > 0n
      ? formatUnits(practiceMoveShares(atomic, price, direction), price.shareDecimals)
      : amount
  const asset = {
    symbol,
    icon: <OriginTokenIcon symbol={origin?.symbol ?? coin.symbol} coins={[]} />,
    detail: savingsMove ? copy.vault : origin?.name ?? copy.ethereum,
  }
  const inbound = kind === "deposit" || kind === "savingsOut"
  const caption = savingsMove ? copy.practice : copy.preview
  const finish = async () => {
    if (!savingsMove) return onClose()
    if (!holding || locked.current) return
    locked.current = true
    try {
      await recordPracticeMove(session, holding, direction, atomic)
      onClose()
    } catch {
      setError(copy.error)
    }
  }
  return (
    <Modal
      variant="bare"
      label={title}
      className="ww-deposit-warning ww-deposit-sheet"
      onClose={onClose}
    >
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel={copy.close} onClick={onClose} />
      </div>
      {review ? (
        <>
          <div className="ww-deposit-sheet__head">
            <GradientText size={24} weight={700}>
              {fmt(copy.reviewTitle, { title: title.toLowerCase() })}
            </GradientText>
          </div>
          <MoveReview
            to={to}
            token={
              symbol === coin.symbol
                ? coin.symbol
                : fmt(copy.swap, {
                    from: inbound ? symbol : coin.symbol,
                    to: inbound ? coin.symbol : symbol,
                  })
            }
            send={
              kind === "savingsOut"
                ? fmt(copy.quantity, { amount: shares, symbol })
                : fmt(copy.quantity, { amount, symbol: inbound ? symbol : coin.symbol })
            }
            receive={
              kind === "savingsIn"
                ? fmt(copy.quantity, { amount: shares, symbol })
                : fmt(copy.quantity, { amount, symbol: inbound ? coin.symbol : symbol })
            }
            total={usd(value)}
            feeLabel={copy.feeLabel}
            fee={copy.fee}
            network={{ hops: [source, destination] }}
            note={caption}
          />
          {error && <p role="alert">{error}</p>}
          <PrimaryGradientButton
            title={savingsMove ? copy.confirm : copy.finish}
            isDisabled={!!error}
            onClick={() => void finish()}
          />
        </>
      ) : (
        <AmountStep
          title={title}
          subtitle={caption}
          send={{
            who: from,
            value: amount,
            onChange: setAmount,
            asset: inbound ? asset : mainAsset,
          }}
          receive={{
            who: to,
            value: kind === "savingsIn" ? shares : amount,
            fee: { figure: copy.fee },
            asset: inbound ? mainAsset : asset,
          }}
          errors={overspent ? [copy.insufficient] : []}
          button={{
            title: savingsMove ? copy.reviewMove : copy.reviewPreview,
            disabled: !Number.isFinite(value) || value <= 0 || overspent || (savingsMove && !price),
            onClick: () => setReview(true),
          }}
        />
      )}
    </Modal>
  )
}
