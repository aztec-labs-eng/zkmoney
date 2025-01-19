import { BrowserRouter, Route, Routes } from "react-router-dom"
import "./index.css"
import { Main, WalletPopup, WalletIFrame } from "./pages"
import { AccountProvider, AssetProvider, PXEProvider, UIConfigProvider } from "src/contexts"

const App = () => {
  return (
    <>
      <UIConfigProvider>
        <PXEProvider>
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
              <Route
                path="/data"
                element={
                  <>
                    <WalletIFrame />
                  </>
                }
              />
              <Route path="*" element={<div>404 Not Found</div>} />
            </Routes>
          </BrowserRouter>
        </PXEProvider>
      </UIConfigProvider>
    </>
  )
}

export default App
