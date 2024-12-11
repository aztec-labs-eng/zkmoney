import { BrowserRouter, Route, Routes } from "react-router-dom";
import { Main } from "./pages/Main";
import "./index.css";
import { WalletPopup } from "./pages/WalletPopup";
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
			</ConfigProvider>
		</>
	);
};

export default App;
