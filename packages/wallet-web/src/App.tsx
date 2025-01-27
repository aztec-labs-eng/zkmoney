import { BrowserRouter, Route, Routes } from "react-router-dom";
import { Main } from "./pages/Main";
import "./index.css";
import { WalletPopup } from "./pages/WalletPopup";
import { UIConfigProvider, AccountProvider, AssetProvider } from "src/contexts";
import { AdvancedSettingsProvider } from "src/contexts/AdvancedSettingsContext";
import { GoogleOAuthProvider } from "@react-oauth/google";
import { PXEProvider } from "./contexts/usePXEContext";

const CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID;

const App = () => {
  return (
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <UIConfigProvider>
        <AdvancedSettingsProvider>
          <PXEProvider>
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
          </PXEProvider>
        </AdvancedSettingsProvider>
      </UIConfigProvider>
    </BrowserRouter>
  );
};

export default App;