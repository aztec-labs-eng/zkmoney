import React, { useState } from "react";
import { Button, Stack, Text } from "@mantine/core";
import { createPXEClient } from "@aztec/aztec.js";
import { ObsidonWalletSDK } from "@obsidon/wallet-sdk";
import { AztecEip1193Account } from "@obsidon/wallet-sdk/eip1193";

const PXE_URL = "http://localhost:8080";

export function Example() {
	const [account, setAccount] = useState<AztecEip1193Account | null>(null);

	const handleClick = async () => {
		console.log("window.location.host: ", window.location.host);
		const pxe = createPXEClient(PXE_URL);
		console.log("Clicked!");
		const sdk = new ObsidonWalletSDK(pxe);
		console.log("sdk: ", sdk);
		const account = await sdk.connect();
		console.log("account: ", account);
		if (!account) return;
		setAccount(account);
	};

	return (
		<Stack align="center" justify="space-between" gap="md" mt={100}>
			<Text size="lg">Example App for Obsidon Wallet</Text>

			{account ? (
				<>
					<Text size="sm">Account: {account.getAddress().toString()}</Text>
					<Button>Send Tx</Button>
				</>
			) : (
				<Button onClick={handleClick}>Connect</Button>
			)}
		</Stack>
	);
}
