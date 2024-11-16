import { BrowserRouter, Route, Routes } from "react-router-dom";
import { Home } from "./pages/Home";
import { Web3AuthProvider } from "@web3auth/modal-react-hooks";
import "./index.css";
import { WalletPopup } from "./pages/WalletPopup";
import { web3AuthContextConfig } from "./backend/utils/web3AuthProviderProps";
import { ThemeProvider } from "./components/contexts/Theme";

const App = () => {
	return (
		<>
			<Web3AuthProvider config={web3AuthContextConfig}>
				<BrowserRouter>
					<Routes>
						<Route
							path="/"
							element={
								<>
									<ThemeProvider>
										<Home />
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
			</Web3AuthProvider>
		</>
	);
};

export default App;
