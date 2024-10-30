import React, { useEffect, useState } from "react";
import { Button, Stack, Text } from "@mantine/core";
import { AztecAddress, createPXEClient } from "@aztec/aztec.js";
import { ObsidonWalletSDK } from "@obsidon/wallet-sdk";
import { AztecEip1193Account } from "@obsidon/wallet-sdk/eip1193";
import { TokenContract } from "@aztec/noir-contracts.js/Token";
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing";

const PXE_URL = "http://localhost:8080";
const pxe = createPXEClient(PXE_URL);

export function Example() {
	const [account, setAccount] = useState<AztecEip1193Account | null>(null);
	const TOKEN_ADDRESS =
		"0x237efd347df63670866e46b0a1eb9d6590e454c6617d1fd0f3de88706385426a";
	const [loading, setLoading] = useState<boolean>(false);

	const handleConnect = async () => {
		setLoading(true);
		console.log("window.location.host: ", window.location.host);

		console.log("Clicked!");
		const sdk = new ObsidonWalletSDK(pxe, {
			fallbackOpenPopup: fallbackOpenPopup,
		});
		console.log("sdk: ", sdk);
		const account = await sdk.connect();
		console.log("account: ", account);
		if (!account) return;
		setAccount(account);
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

		console.log("txHash: ", txHash.txHash.toString());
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

export const fallbackOpenPopup: any = async (openPopup: any) => {
	return new Promise<Window | null>((resolve) => {
		// Create a modal or notification to inform the user
		const modal = document.createElement("div");
		modal.style.position = "fixed";
		modal.style.top = "0";
		modal.style.left = "0";
		modal.style.width = "100%";
		modal.style.height = "100%";
		modal.style.backgroundColor = "rgba(0, 0, 0, 0.5)";
		modal.style.display = "flex";
		modal.style.justifyContent = "center";
		modal.style.alignItems = "center";
		modal.style.zIndex = "1000";

		const content = document.createElement("div");
		content.style.backgroundColor = "#fff";
		content.style.padding = "20px";
		content.style.borderRadius = "8px";
		content.style.textAlign = "center";

		const message = document.createElement("p");
		message.textContent =
			"Unable to open the wallet popup automatically. Please click the button below to open it.";

		const button = document.createElement("button");
		button.textContent = "Open Wallet";
		button.style.padding = "10px 20px";
		button.style.marginTop = "10px";
		button.style.cursor = "pointer";

		button.onclick = () => {
			const popup = openPopup();
			if (popup) {
				resolve(popup);
				document.body.removeChild(modal);
			} else {
				resolve(null);
				alert("Failed to open the wallet popup.");
				document.body.removeChild(modal);
			}
		};

		content.appendChild(message);
		content.appendChild(button);
		modal.appendChild(content);
		document.body.appendChild(modal);
	});
};
