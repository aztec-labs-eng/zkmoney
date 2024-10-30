import "@mantine/core/styles.css";
import "@mantine/notifications/styles.css";
import {
	useTheme,
	// AppContextProviderComponent,
} from "./contexts";
import { AppShell, MantineProvider } from "@mantine/core";
import {
	BrowserRouter,
	HashRouter,
	Outlet,
	Route,
	Routes,
} from "react-router-dom";
// import { Wallet, Bridge, Swap, Setting } from "./pages";
import { Wallet } from "./pages";
import { Header, Footer } from "./components";
import { Notifications } from "@mantine/notifications";
import {
	Web3AuthInnerContext,
	Web3AuthProvider,
} from "@web3auth/modal-react-hooks";
import { web3AuthContextConfig } from "./sdk/web3auth/web3AuthProviderProps";
import { WalletServicesProvider } from "@web3auth/wallet-services-plugin-react-hooks";
import { WalletServerState } from "./backend/state";

const MainLayout = (props: {
	isDarkTheme: boolean;
	toggleTheme: () => void;
}) => {
	return (
		<>
			<Header isDarkTheme={props.isDarkTheme} toggleTheme={props.toggleTheme} />
			<Outlet />
			<Footer isDarkTheme={props.isDarkTheme} />
		</>
	);
};

const App = () => {
	const { isDarkTheme, toggleTheme } = useTheme();
	console.log("isDarkTheme: ", isDarkTheme);

	return (
		<>
			<MantineProvider>
				{/* <AppContextProviderComponent> */}
				<Web3AuthProvider config={web3AuthContextConfig}>
					<WalletServicesProvider context={Web3AuthInnerContext}>
						<AppShell
							style={{
								backgroundColor: isDarkTheme ? "#251D37" : "#CEAAFD",
								background: isDarkTheme
									? "linear-gradient(135deg, #251D37, #340651)"
									: "linear-gradient(135deg, #CEAAFD, #F9F5FD)",
							}}
						>
							<AppShell.Main>
								<Notifications />
								<BrowserRouter>
									<Routes>
										<Route
											element={
												<MainLayout
													isDarkTheme={isDarkTheme}
													toggleTheme={toggleTheme}
												/>
											}
										>
											<Route
												path="/"
												element={
													<>
														<Wallet isDarkTheme={isDarkTheme} />
													</>
												}
											/>
											<Route
												path="/bridge"
												element={
													<>
														<Wallet isDarkTheme={isDarkTheme} />
													</>
												}
											/>
											<Route
												path="/swap"
												element={
													<>
														<Wallet isDarkTheme={isDarkTheme} />
													</>
												}
											/>
											<Route
												path="/setting"
												element={
													<>
														<Wallet isDarkTheme={isDarkTheme} />
													</>
												}
											/>
										</Route>

										<Route
											path="/confirm"
											element={<WalletServerState isDarkTheme={isDarkTheme} />}
										/>

										<Route path="*" element={<div>404 Not Found</div>} />
									</Routes>
								</BrowserRouter>
							</AppShell.Main>
						</AppShell>
					</WalletServicesProvider>
				</Web3AuthProvider>
				{/* </AppContextProviderComponent> */}
			</MantineProvider>
		</>
	);
};

export default App;
