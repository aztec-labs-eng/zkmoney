import { useEffect, useState } from "react";
import { Button, Stack, Text } from "@mantine/core";
import { AztecAddress, createPXEClient, Fr } from "@aztec/aztec.js";
import { ObsidionWalletSDK } from "@obsidion/wallet-sdk";
import { Eip1193Account } from "@obsidion/wallet-sdk/eip1193";
import { TokenContract } from "@aztec/noir-contracts.js/Token";
import { useAccount } from "./react";
// import { useAccount } from "@obsidion/wallet-sdk/react";
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing";
import { toast, ToastContent, ToastOptions } from "react-toastify";

const OBSIDON_WALLET_URL = "http://localhost:5173";
const PXE_URL = "http://localhost:8080";
const pxe = createPXEClient(PXE_URL);
export const fallbackOpenPopup: any = async (openPopup: any) => {
	return new Promise<Window | null>((resolve) => {
		const handleConfirm = () => {
			resolve(openPopup());
			toast.dismiss(toastId);
		};

		const handleCancel = () => {
			resolve(null);
			toast.dismiss(toastId);
		};

		const toastContent: ToastContent = (
			<ConfirmToast onConfirm={handleConfirm} onCancel={handleCancel} />
		);

		const toastOptions: ToastOptions = {
			autoClose: false,
			closeOnClick: false,
			draggable: false,
			// Optional: Customize the toast's appearance
			style: { minWidth: "300px" },
		};

		const toastId = toast(toastContent, toastOptions);
	});
};

const sdk = new ObsidionWalletSDK(pxe, {
	fallbackOpenPopup: fallbackOpenPopup,
	walletUrl: OBSIDON_WALLET_URL,
});

export function Example() {
	// const [account, setAccount] = useState<Eip1193Account | null>(null);
	const account = useAccount(sdk);

	const TOKEN_ADDRESS =
		"0x1be76c4cb991a0a8d372ee2a53f8f72db8bed356436db954fa774eac8cd23881";
	const [loading, setLoading] = useState<boolean>(false);

	// console.log("account: ", account?.getAddress().toString());

	// call this once 5 seconds
	// useEffect(() => {
	// 	const interval = setInterval(() => {
	// 		console.log("interval");

	// 		const acc = sdk.getAccount();
	// 		console.log("acc: ", acc);
	// 	}, 5000);
	// 	return () => clearInterval(interval);
	// }, []);

	const handleConnect = async () => {
		setLoading(true);
		console.log("window.location.host: ", window.location.host);

		console.log("Clicked!");
		// const sdk = new ObsidionWalletSDK(pxe, {
		// 	fallbackOpenPopup: fallbackOpenPopup,
		// 	walletUrl: OBSIDON_WALLET_URL,
		// });
		console.log("sdk: ", sdk);

		// let account;

		// try {
		// 	account = await sdk.getSelectedAccount();
		// 	console.log("accoun w/ getSelectedAccount", account);
		// } catch (e) {
		// 	console.log("error: ", e);
		// 	account = await sdk.connect();
		// 	console.log("accoun w/ connect", account);
		// }
		const account = await sdk.connect();

		console.log("account: ", account);

		if (!account) return;
		// setAccount(account);
		setLoading(false);
	};

	const handleSendTx = async () => {
		if (!account) return;
		setLoading(true);
		const accs = await getDeployedTestAccountsWallets(pxe);

		const tokenContract = await TokenContract.at(
			AztecAddress.fromString(TOKEN_ADDRESS),
			account
		);
		console.log("sending tokne");

		const txHash = await tokenContract
			.withWallet(account)
			.methods.transfer_public(account.getAddress(), accs[1].getAddress(), 1, 0)
			.send()
			.wait();

		// console.log("txHash: ", txHash.txHash.toString());
		console.log("txHash: ", txHash);
		setLoading(false);
	};

	return (
		<Stack align="center" justify="space-between" gap="md" mt={100}>
			<Text mb={30} size="30px">
				Example App
			</Text>

			{account ? (
				<>
					<Text size="sm">Account: {account.getAddress().toString()}</Text>
					<Button mt={10} onClick={handleSendTx}>
						Send Token
					</Button>
				</>
			) : (
				<>
					<Button onClick={handleConnect}>Connect</Button>
				</>
			)}
			{loading && <Text>Loading...</Text>}
		</Stack>
	);
}

// fallbackOpenPopup.ts
// export type FallbackOpenPopup = (
// 	openPopup: () => Window | null
// ) => Promise<Window | null>;

// export const fallbackOpenPopup: any = async (openPopup: any) => {
// 	return new Promise<Window | null>((resolve) => {
// 		// Create a modal or notification to inform the user
// 		const modal = document.createElement("div");
// 		modal.style.position = "fixed";
// 		modal.style.top = "0";
// 		modal.style.left = "0";
// 		modal.style.width = "100%";
// 		modal.style.height = "100%";
// 		modal.style.backgroundColor = "rgba(0, 0, 0, 0.5)";
// 		modal.style.display = "flex";
// 		modal.style.justifyContent = "center";
// 		modal.style.alignItems = "center";
// 		modal.style.zIndex = "1000";

// 		const content = document.createElement("div");
// 		content.style.backgroundColor = "#fff";
// 		content.style.padding = "20px";
// 		content.style.borderRadius = "8px";
// 		content.style.textAlign = "center";

// 		const message = document.createElement("p");
// 		message.textContent =
// 			"Unable to open the wallet popup automatically. Please click the button below to open it.";

// 		const button = document.createElement("button");
// 		button.textContent = "Open Wallet";
// 		button.style.padding = "10px 20px";
// 		button.style.marginTop = "10px";
// 		button.style.cursor = "pointer";

// 		button.onclick = () => {
// 			const popup = openPopup();
// 			if (popup) {
// 				resolve(popup);
// 				document.body.removeChild(modal);
// 			} else {
// 				resolve(null);
// 				alert("Failed to open the wallet popup.");
// 				document.body.removeChild(modal);
// 			}
// 		};

// 		content.appendChild(message);
// 		content.appendChild(button);
// 		modal.appendChild(content);
// 		document.body.appendChild(modal);
// 	});
// };

// export const fallbackOpenPopup: any = async (openPopup: any) => {
// 	if (!toast.confirm) {
// 		return null;
// 	}
// 	const result = await toast.confirm(
// 		{
// 			confirmText: "Please confirm the transaction",
// 			yes: "Open Wallet",
// 			no: "Deny",
// 		},
// 		{
// 			duration: Infinity,
// 		}
// 	);
// 	if (!result) {
// 		return null;
// 	}
// 	return openPopup();
// };
interface ConfirmToastProps {
	onConfirm: () => void;
	onCancel: () => void;
}

const ConfirmToast: React.FC<ConfirmToastProps> = ({ onConfirm, onCancel }) => (
	<div>
		<p>Please confirm the transaction</p>
		<div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
			<button
				onClick={onCancel}
				style={{
					background: "red",
					color: "white",
					border: "none",
					padding: "8px 12px",
					cursor: "pointer",
				}}
			>
				Deny
			</button>
			<button
				onClick={onConfirm}
				style={{
					background: "green",
					color: "white",
					border: "none",
					padding: "8px 12px",
					cursor: "pointer",
				}}
			>
				Open Wallet
			</button>
		</div>
	</div>
);
