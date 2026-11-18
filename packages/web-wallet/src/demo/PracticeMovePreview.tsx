import { useRef, useState } from "react"
import { parseUnits, formatUnits } from "viem"
import { recordPracticeMove } from "./recordPracticeMove"
import { moveLine } from "../features/savings/savingsLine"
import { GradientText, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core"
import { useSession } from "../session/session"
import { AmountStep } from "../ui/flow/AmountStep/AmountStep"
import { Modal } from "../ui/Modal"
import { MoveReview } from "../ui/MoveReview/MoveReview"
import { parseAmount, usd } from "../ui/format"
import { mainTransferAsset, withdrawalReceiveAsset } from "../features/withdraw/withdrawAssets"
import { OriginTokenIcon } from "../ui/CoinIcon/CoinIcon"

const routes = {
  deposit: ["Deposit funds", "Demo Ethereum wallet", "Main account", "Ethereum", "Aztec"],
  withdraw: ["Withdraw funds", "Main account", "Demo Ethereum wallet", "Aztec", "Ethereum"],
  savingsIn: ["Move to Savings", "Main account", "Savings account", "Aztec", "Savings vault"],
  savingsOut: ["Move to Main", "Savings account", "Main account", "Savings vault", "Aztec"],
} as const

export function PracticeMovePreview({
  kind,
  onClose,
  initialAmount = "",
  recipient,
  origin,
  holdingId,
}: {
  kind: keyof typeof routes
  onClose: () => void
  initialAmount?: string
  recipient?: string
  origin?: { name: string; symbol: string }
  holdingId?: string
}) {
  const [amount, setAmount] = useState(initialAmount)
  const [review, setReview] = useState(false)
  const [title, from, target, defaultSource, destination] = routes[kind]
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
  const shares = price
    ? formatUnits(
        (atomic * 10n ** BigInt(price.shareDecimals)) / price.sharePrice,
        price.shareDecimals,
      )
    : amount
  const asset = {
    symbol,
    icon: <OriginTokenIcon symbol={origin?.symbol ?? coin.symbol} coins={[]} />,
    detail: savingsMove ? "Savings vault" : origin?.name ?? "Ethereum",
  }
  const inbound = kind === "deposit" || kind === "savingsOut"
  const caption = savingsMove
    ? "Practice move. Only your demo balances and activity will change."
    : "Preview only. No wallet will be connected and no funds will move."
  const finish = async () => {
    if (!savingsMove) return onClose()
    if (!holding || locked.current) return
    locked.current = true
    try {
      await recordPracticeMove(session, holding, direction, atomic)
      onClose()
    } catch {
      setError("The demo could not record this move. Exit and reopen the demo to reset it.")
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
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
      </div>
      {review ? (
        <>
          <div className="ww-deposit-sheet__head">
            <GradientText size={24} weight={700}>
              Review {title.toLowerCase()}
            </GradientText>
          </div>
          <MoveReview
            to={to}
            token={
              symbol === coin.symbol
                ? coin.symbol
                : inbound
                ? symbol + " → " + coin.symbol
                : coin.symbol + " → " + symbol
            }
            send={
              kind === "savingsOut"
                ? shares + " " + symbol
                : amount + " " + (inbound ? symbol : coin.symbol)
            }
            receive={
              kind === "savingsIn"
                ? shares + " " + symbol
                : amount + " " + (inbound ? coin.symbol : symbol)
            }
            total={usd(value)}
            feeLabel="Practice fee"
            fee="$0.00"
            network={{ hops: [source, destination] }}
            note={caption}
          />
          {error && <p role="alert">{error}</p>}
          <PrimaryGradientButton
            title={savingsMove ? "Confirm practice move" : "Finish preview"}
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
            fee: { figure: "$0.00" },
            asset: inbound ? mainAsset : asset,
          }}
          errors={overspent ? ["Balance not enough"] : []}
          button={{
            title: savingsMove ? "Review move" : "Review preview",
            disabled: !Number.isFinite(value) || value <= 0 || overspent || (savingsMove && !price),
            onClick: () => setReview(true),
          }}
        />
      )}
    </Modal>
  )
}
