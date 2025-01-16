import { BrowserRouter, Route, Routes } from "react-router-dom"
import { Main } from "./pages/Main"
import "./index.css"
import { WalletPopup } from "./pages/WalletPopup"
import { ConfigProvider, AccountProvider, AssetProvider, ThemeProvider } from "src/contexts"
import { AdvancedSettingsProvider } from "src/contexts/AdvancedSettingsContext"
import { GoogleOAuthProvider } from "@react-oauth/google"

const CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID

const App = () => {
  return (
    <AdvancedSettingsProvider>
      <ConfigProvider>
        <ThemeProvider>
          <BrowserRouter>
          <GoogleOAuthProvider clientId={CLIENT_ID}>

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
              </GoogleOAuthProvider>
          </BrowserRouter>
        </ThemeProvider>
      </ConfigProvider>
    </AdvancedSettingsProvider>
  )
}

export default App
