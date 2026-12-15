import { useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { BalanceHeroCard, type HomeQuickAction } from "@obsidion/web-ds"
import { useActionState } from "@obsidion/wallet-features/flows/useActionGate"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { useOpenDeposit } from "../../registration/useOpenDeposit"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { MoveFundsSheet } from "../../savings/MoveFundsSheet/MoveFundsSheet"
import { useSavings } from "@obsidion/wallet-features/flows/savings/useSavings"
import { useSession } from "../../../session/session"
import { useDemoMode } from "../../../dev/demoFlag"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import copy from "./BalanceHero.copy"

/** A dollar figure split at its cents, as the hero sets them. */
const splitCents = (text: string) => {
  const dot = text.lastIndexOf(".")
  return dot < 0 ? { amount: text } : { amount: text.slice(0, dot), fraction: text.slice(dot) }
}

/**
 * The balance hero with the wallet's actions, shared by Accounts and Wallet: Deposit, Request,
 * Send, Move and Withdraw, without Request on a phone, and Move only where a move can happen.
 */
export function BalanceHero(props: {
  figure: string
  loading: boolean
  busy: boolean
  amountTestId: string
  caption: string
  children?: ReactNode
}) {
  const navigate = useNavigate()
  const session = useSession()
  const guard = useScreenFlow(
    {
      state: useActionState(session, useDemoMode().active()),
      page: session.page,
      openMigrationDialog,
    },
    openActionGuard,
  ).press
  const openDeposit = useOpenDeposit()
  const savings = useSavings(session)
  const phone = usePhoneLayout()
  const [moving, setMoving] = useState(false)

  const actions: HomeQuickAction[] = [
    {
      title: copy.actions.deposit,
      icon: "arrow-down-line",
      onClick: () => guard("deposit", () => openDeposit()),
    },
    ...(phone
      ? []
      : [
          {
            title: copy.actions.request,
            icon: "arrow-left-down-line",
            onClick: () => guard("receive", () => navigate("/receive")),
          },
        ]),
    {
      title: copy.actions.send,
      icon: "arrow-right-up-line",
      onClick: () => guard("send", () => navigate("/send")),
    },
    ...(savings.available
      ? [
          {
            title: copy.actions.move,
            icon: "arrow-left-right-fill",
            onClick: () => guard("savings", () => setMoving(true)),
          },
        ]
      : []),
    {
      title: copy.actions.withdraw,
      icon: "expand-right-line",
      onClick: () => guard("withdraw", () => navigate("/withdraw")),
    },
  ]

  return (
    <>
      <BalanceHeroCard
        {...splitCents(props.figure)}
        loading={props.loading}
        busy={props.busy}
        amountTestId={props.amountTestId}
        caption={props.caption}
        actions={actions}
      >
        {props.children}
      </BalanceHeroCard>
      {moving && <MoveFundsSheet direction="in" onClose={() => setMoving(false)} />}
    </>
  )
}
