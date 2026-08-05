import { useState } from "react"
import { ZkMoneyRoot } from "@obsidion/web-ds"
import { BrowserRouter, Navigate, Outlet, Route, Routes } from "react-router-dom"
import { createServices } from "./services/createServices"
import { ServicesProvider } from "./services/ServicesContext"
import { PrefsProvider } from "./state/PrefsProvider"
import { SessionProvider, useSession } from "./state/SessionProvider"
import { ConnectScreen } from "./features/connect/ConnectScreen"
import { OverviewScreen } from "./features/overview/OverviewScreen"
import { DepositsScreen } from "./features/deposits/DepositsScreen"
import { DepositDetailScreen } from "./features/deposits/DepositDetailScreen"
import { WithdrawalsScreen } from "./features/withdrawals/WithdrawalsScreen"
import { WithdrawalDetailScreen } from "./features/withdrawals/WithdrawalDetailScreen"
import { BalancesScreen } from "./features/balances/BalancesScreen"
import { PaylinksScreen } from "./features/paylinks/PaylinksScreen"
import { AccountsScreen } from "./features/accounts/AccountsScreen"
import { SettingsScreen } from "./features/settings/SettingsScreen"
import { RecoveryFlowScreen } from "./features/flow/RecoveryFlowScreen"
import { ShellLayout } from "./ui/ShellLayout"

/** Everything behind here needs a connected account; the gate bounces back to the welcome page. */
function ConnectedGate() {
  const { account } = useSession()
  if (!account) return <Navigate to="/" replace />
  return <Outlet />
}

export function App() {
  const [services] = useState(createServices)
  return (
    <ZkMoneyRoot flush style={{ minHeight: "100dvh" }}>
      <ServicesProvider services={services}>
        <SessionProvider>
          <PrefsProvider>
            <BrowserRouter>
              <Routes>
                <Route path="/" element={<ConnectScreen />} />
                <Route element={<ConnectedGate />}>
                  <Route element={<ShellLayout />}>
                    <Route path="/overview" element={<OverviewScreen />} />
                    <Route path="/deposits" element={<DepositsScreen />} />
                    <Route path="/deposits/:id" element={<DepositDetailScreen />} />
                    <Route path="/withdrawals" element={<WithdrawalsScreen />} />
                    <Route path="/withdrawals/:id" element={<WithdrawalDetailScreen />} />
                    <Route path="/balances" element={<BalancesScreen />} />
                    <Route path="/paylinks" element={<PaylinksScreen />} />
                    <Route path="/accounts" element={<AccountsScreen />} />
                    <Route path="/settings" element={<SettingsScreen />} />
                    <Route path="/flow/:assetKind/:assetId" element={<RecoveryFlowScreen />} />
                  </Route>
                </Route>
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </BrowserRouter>
          </PrefsProvider>
        </SessionProvider>
      </ServicesProvider>
    </ZkMoneyRoot>
  )
}
