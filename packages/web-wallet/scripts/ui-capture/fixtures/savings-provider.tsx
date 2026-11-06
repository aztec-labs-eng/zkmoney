import { useMemo, type ReactNode } from "react"
import { SavingsProvider } from "@obsidion/front-core"
import { WebSavingsProvider as Actual } from "../../../src/features/savings/SavingsProvider/SavingsProvider"
import { useSession } from "../../../src/session/session"
import { captureSavingsSource, savingsFixture } from "./savings-fixture"
export * from "../../../src/features/savings/SavingsProvider/SavingsProvider"

/** The fixture's source stands in for the session's, which a demo never opens. */
export function WebSavingsProvider({ children }: { children: ReactNode }) {
  const { balances, savingsMoves } = useSession()
  const fixture = savingsFixture()
  const source = useMemo(
    () => (fixture ? captureSavingsSource(savingsMoves) : null),
    [fixture, savingsMoves],
  )
  if (!fixture) return <Actual>{children}</Actual>
  return (
    <SavingsProvider source={source} balances={balances.records}>
      {children}
    </SavingsProvider>
  )
}
