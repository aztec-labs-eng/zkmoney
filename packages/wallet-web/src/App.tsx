import { BrowserRouter, Route, Routes } from "react-router-dom"
import { Main } from "./pages/Main"
import "./index.css"
import { WalletPopup } from "./pages/WalletPopup"
import { ConfigProvider, AccountProvider, AssetProvider, ThemeProvider } from "src/contexts"
import { AdvancedSettingsProvider } from "src/contexts/AdvancedSettingsContext"

const App = () => {
  return (
    <AdvancedSettingsProvider>
      <ConfigProvider>
        <ThemeProvider>
          <BrowserRouter>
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
        </ThemeProvider>
      </ConfigProvider>
    </AdvancedSettingsProvider>
  )
}

export default App
