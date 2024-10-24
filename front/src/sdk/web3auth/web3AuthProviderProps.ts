import { Web3AuthContextConfig } from "@web3auth/modal-react-hooks";
import { Web3AuthOptions } from "@web3auth/modal";
import { EthereumPrivateKeyProvider } from "@web3auth/ethereum-provider";
import { CHAIN_NAMESPACES, WEB3AUTH_NETWORK } from "@web3auth/base";
import { AuthAdapter } from "@web3auth/auth-adapter";
import { CommonPrivateKeyProvider } from "@web3auth/base-provider";

// https://web3auth.io/docs/connect-blockchain/other

const chainConfig = {
	chainNamespace: CHAIN_NAMESPACES.OTHER,
	chainId: "0x1",
	rpcTarget: "http://localhost:8080",
};
const privateKeyProvider = new CommonPrivateKeyProvider({
	config: { chainConfig },
});

const web3AuthOptions: Web3AuthOptions = {
	chainConfig,
	clientId:
		"BFKe_oh9mxV867ZLcO-5lZ70SKP06hN5bDm6bVdsO8JA_OGDvembG6Ed2ta-Mr-pWwQzuszXXm7VTm-1pdANmy0",
	web3AuthNetwork: WEB3AUTH_NETWORK.SAPPHIRE_DEVNET,
	uiConfig: {
		uxMode: "popup",
		// uxMode: "redirect",
		appName: "W3A Heroes",
		appUrl: "https://web3auth.io/",
		theme: {
			primary: "#7ed6df",
		},
		logoLight: "https://web3auth.io/images/web3authlog.png",
		logoDark: "https://web3auth.io/images/web3authlogodark.png",
		defaultLanguage: "en", // en, de, ja, ko, zh, es, fr, pt, nl, tr
		mode: "auto", // whether to enable dark mode. defaultValue: auto
		useLogoLoader: true,
	},
	privateKeyProvider: privateKeyProvider,
	sessionTime: 86400, // 1 day
	// TODO: figure out best session time
	// sessionTime: 10, // 1 day
	// useCoreKitKey: true,
};

const authAdapter = new AuthAdapter({
	loginSettings: {
		mfaLevel: "optional",
	},
	adapterSettings: {
		uxMode: "popup",
		// uxMode: "redirect",
		whiteLabel: {
			logoLight: "https://web3auth.io/images/web3authlog.png",
			logoDark: "https://web3auth.io/images/web3authlogodark.png",
			defaultLanguage: "en", // en, de, ja, ko, zh, es, fr, pt, nl, tr
			mode: "dark", // whether to enable dark, light or auto mode. defaultValue: auto [ system theme]
		},
		mfaSettings: {
			deviceShareFactor: {
				enable: true,
				priority: 1,
				mandatory: true,
			},
			backUpShareFactor: {
				enable: true,
				priority: 2,
				mandatory: false,
			},
			socialBackupFactor: {
				enable: true,
				priority: 3,
				mandatory: false,
			},
			passwordFactor: {
				enable: true,
				priority: 4,
				mandatory: true,
			},
		},
	},
});

// const walletServicesPlugin = new WalletServicesPlugin();

// const adapters = await getInjectedAdapters({options: web3AuthOptions});
// const adapters = await getDefaultExternalAdapters({ options: web3AuthOptions });

export const web3AuthContextConfig: Web3AuthContextConfig = {
	web3AuthOptions,
	adapters: [authAdapter],
	// plugins: [walletServicesPlugin],
};
