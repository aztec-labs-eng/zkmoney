import { PrimaryGradientButton } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/card/card.copy"
import { Route, Routes } from "react-router-dom"
import { ApplyScreen } from "./ApplyScreen"
import { CapsScreen } from "./CapsScreen"
import { CardDetailsScreen } from "./CardDetailsScreen"
import { CardHome } from "./CardHome"
import { SessionCardProvider } from "./CardProvider"
import { CardScreen, ErrorNote } from "./cardParts"
import { FundScreen } from "./FundScreen"
import { HistoryScreen } from "./HistoryScreen"
import { RecoveryScreen } from "./RecoveryScreen"
import { WithdrawScreen } from "./WithdrawScreen"

/** The screens of the card tab, by path under `/card`. */
export function CardScreens() {
  return (
    <Routes>
      <Route index element={<CardHome />} />
      <Route path="apply" element={<ApplyScreen />} />
      <Route path="fund" element={<FundScreen />} />
      <Route path="details" element={<CardDetailsScreen />} />
      <Route path="caps" element={<CapsScreen />} />
      <Route path="withdraw" element={<WithdrawScreen />} />
      <Route path="history" element={<HistoryScreen />} />
      <Route path="recovery" element={<RecoveryScreen />} />
    </Routes>
  )
}

/**
 * The card tab, routed at `/card/*`. App.tsx loads this module lazily, so the card code, the Vault contract and the
 * Card System clients load only when the user opens the tab (NFR 39). It opens the real card client over the
 * session, and shows the client's own error when the build lacks the config or the Vault.
 */
export default function CardRoutes() {
  return (
    <SessionCardProvider
      fallback={(state) =>
        state.status === "loading" ? (
          <CardScreen title={copy.title} backTo={null}>
            <p data-testid="card-loading">{copy.loading}</p>
          </CardScreen>
        ) : (
          <CardScreen title={copy.title} backTo={null}>
            <ErrorNote message={state.message} />
            <PrimaryGradientButton
              title={copy.retry}
              onClick={() => window.location.reload()}
              testId="card-retry"
            />
          </CardScreen>
        )
      }
    >
      <CardScreens />
    </SessionCardProvider>
  )
}
