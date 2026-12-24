import type { ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { BalanceHeroCard, type HomeQuickAction } from "@obsidion/web-ds"
import { useActionState } from "@obsidion/wallet-features/flows/useActionGate"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { useOpenDeposit } from "../../registration/useOpenDeposit"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { useSession } from "../../../session/session"
import { useDemoMode } from "../../../dev/demoFlag"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import { splitCents } from "../../parts/format"
import copy from "./BalanceHero.copy"

/**
 * The balance hero with the wallet's actions, shared by Accounts and Wallet: Deposit, Receive,
 * Send and Withdraw, without Receive on a phone.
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
  const phone = usePhoneLayout()

  const actions: HomeQuickAction[] = [
    {
      title: copy.actions.deposit,
      icon: phone ? "arrow-down-bold" : "arrow-down",
      onClick: () => guard("deposit", () => openDeposit()),
    },
    ...(phone
      ? []
      : [
          {
            title: copy.actions.request,
            icon: "arrow-down-left",
            onClick: () => guard("receive", () => navigate("/receive")),
          },
        ]),
    {
      title: copy.actions.send,
      icon: phone ? "arrow-up-right-bold" : "arrow-up-right",
      onClick: () => guard("send", () => navigate("/send")),
    },
    {
      title: copy.actions.withdraw,
      icon: phone ? "arrow-line-right-bold" : "arrow-line-right",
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
    </>
  )
}
