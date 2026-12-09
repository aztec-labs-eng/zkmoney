import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { atOrBelow, SecondaryPage } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import { useActionState } from "@obsidion/wallet-features/flows/useActionGate"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { useSession } from "../../../session/session"
import {
  ActivityDetailHost,
  useActivityHost,
} from "../../activity/ActivityDetailHost/ActivityDetailHost"
import { SAVINGS_PATH } from "../../shell/navPaths"
import { useMediaQuery, usePhoneLayout } from "../../parts/usePhoneLayout"
import { EarningsCalculator } from "../../savings/EarningsCalculator"
import { MoveFundsSheet } from "../../savings/MoveFundsSheet/MoveFundsSheet"
import {
  moveInLine,
  savingsTotal,
  selectOfferedRate,
  selectSavingsRate,
} from "@obsidion/front-core"
import { useSavings } from "@obsidion/wallet-features/flows/savings/useSavings"
import copy from "./EarningsCalculatorScreen.copy"

/** The calculator's page, under Savings. */
export const SAVINGS_CALCULATOR_PATH = `${SAVINGS_PATH}/calculator`

/** What Savings could grow to, as its own page reached from Savings. */
export function EarningsCalculatorScreen() {
  return (
    <ActivityDetailHost>
      <Calculator />
    </ActivityDetailHost>
  )
}

function Calculator() {
  const navigate = useNavigate()
  const session = useSession()
  const guard = useScreenFlow(
    {
      state: useActionState(session, session.page.demo.active()),
      page: session.page,
      openMigrationDialog,
    },
    openActionGuard,
  ).press
  const phone = usePhoneLayout()
  // At the compact width the form and the chart no longer fit side by side, so they stack as on a phone.
  const stacked = useMediaQuery(atOrBelow("compact"))
  const { balances } = session
  const balance = useStore(balances.view)
  const savings = useSavings(session)
  const { feed } = useActivityHost()
  // The account's own rate across what it holds; with nothing held, the rate Savings offers.
  const own = selectSavingsRate(savings, feed.arriving.savingsInto)
  const apy = own ?? selectOfferedRate(savings)
  const [adding, setAdding] = useState<string>()
  return (
    <>
      <SecondaryPage
        title={copy.title}
        back={{ label: copy.back, style: "link", onClick: () => navigate(SAVINGS_PATH) }}
        width="wide"
        testId="earnings-calculator"
      >
        <EarningsCalculator
          apy={apy}
          combined={own !== undefined}
          balances={{
            savings: savingsTotal(savings),
            main: balance.known ? balance.main?.atomic ?? 0n : undefined,
          }}
          phone={phone || stacked}
          onAdd={
            moveInLine(savings)
              ? (amount) => guard("savings", () => setAdding(amount > 0 ? String(amount) : ""))
              : undefined
          }
        />
      </SecondaryPage>
      {adding !== undefined && (
        <MoveFundsSheet
          direction="in"
          initialAmount={adding}
          onClose={() => setAdding(undefined)}
        />
      )}
    </>
  )
}
