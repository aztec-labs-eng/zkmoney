import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { atOrBelow, PageHeader } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import { useActionGuard } from "../../actionGate"
import { useSession } from "../../../session/session"
import {
  ActivityDetailHost,
  useActivityHost,
} from "../../../ui/activity/ActivityDetailHost/ActivityDetailHost"
import { SAVINGS_PATH } from "../../../ui/navPaths"
import { useMediaQuery, usePhoneLayout } from "../../../ui/usePhoneLayout"
import { EarningsCalculator } from "../EarningsCalculator"
import { MoveFundsSheet } from "../MoveFundsSheet/MoveFundsSheet"
import {
  moveInLine,
  savingsTotal,
  selectOfferedRate,
  selectSavingsRate,
} from "@obsidion/front-core"
import { useSavings } from "../useSavings"
import copy from "./EarningsCalculatorScreen.copy"
import styles from "./EarningsCalculatorScreen.module.css"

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
  const guard = useActionGuard()
  const phone = usePhoneLayout()
  // At the compact width the form and the chart no longer fit side by side, so they stack as on a phone.
  const stacked = useMediaQuery(atOrBelow("compact"))
  const { balances } = useSession()
  const balance = useStore(balances.view)
  const savings = useSavings()
  const { feed } = useActivityHost()
  // The account's own rate across what it holds; with nothing held, the rate Savings offers.
  const own = selectSavingsRate(savings, feed.arriving.savingsInto)
  const apy = own ?? selectOfferedRate(savings)
  const [adding, setAdding] = useState<string>()
  return (
    <>
      <div className={styles.page} data-testid="earnings-calculator">
        <PageHeader
          title={copy.title}
          back={{ label: copy.back, style: "link", onClick: () => navigate(SAVINGS_PATH) }}
        />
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
      </div>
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
