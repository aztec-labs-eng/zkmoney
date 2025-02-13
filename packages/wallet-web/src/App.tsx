import { BrowserRouter, Route, Routes } from "react-router-dom"
import { Main } from "./pages/Main"
import "./index.css"
import { WalletPopup } from "./pages/WalletPopup"
import { AccountProvider, AssetProvider, PXEProvider, UIConfigProvider } from "src/contexts"
import { AdvancedSettingsProvider } from "./contexts/AdvancedSettingsContext"
import { GoogleOAuthProvider } from "@react-oauth/google";
const App = () => {
  return (
    <>
      <AdvancedSettingsProvider>
        <UIConfigProvider>
          <PXEProvider>
          <GoogleOAuthProvider clientId={import.meta.env.VITE_GOOGLE_CLIENT_ID}>
            <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
              <Routes>
                <Route
                path="/"
                element={
                  <>
                    <AccountProvider>
                      <AssetProvider>
                        <Main />
                      </AssetProvider>
                    </AccountProvider>
                  </>
                }
              />
              <Route
                path="/sign"
                element={
                  <>
                    <WalletPopup />
                  </>
                }
              />
              <Route path="*" element={<div>404 Not Found</div>} />
            </Routes>
          </BrowserRouter>
          </GoogleOAuthProvider>

          </PXEProvider>
        </UIConfigProvider>
      </AdvancedSettingsProvider>
    </>
  )
}

export default App;