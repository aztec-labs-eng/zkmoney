import { BrowserRouter, Route, Routes } from "react-router-dom";
import { Main } from "./pages/Main";
import { Web3AuthProvider } from "@web3auth/modal-react-hooks";
import "./index.css";
import { WalletPopup } from "./pages/WalletPopup";
import { web3AuthContextConfig } from "./backend/utils/web3AuthProviderProps";
import {
  ConfigProvider,
  AccountProvider,
  AssetProvider,
  ThemeProvider,
} from "src/contexts";

const App = () => {
  return (
    <>
      <ConfigProvider>
        <Web3AuthProvider config={web3AuthContextConfig}>
          <AccountProvider>
            <AssetProvider>
              <BrowserRouter>
                <Routes>
                  <Route
                    path="/"
                    element={
                      <>
                        <ThemeProvider>
                          <Main />
                        </ThemeProvider>
                      </>
                    }
                  />
                  <Route
                    path="/sign"
                    element={
                      <>
                        <WalletPopup isDarkTheme={false} />
                      </>
                    }
                  />
                  <Route path="*" element={<div>404 Not Found</div>} />
                </Routes>
              </BrowserRouter>
            </AssetProvider>
          </AccountProvider>
        </Web3AuthProvider>
      </ConfigProvider>
    </>
  );
};

export default App;
