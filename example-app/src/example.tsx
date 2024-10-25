import React from "react";
import { Button, Stack, Text } from "@mantine/core";
import { createPXEClient } from "@aztec/aztec.js";
import { ShieldswapWalletSdk } from "@obsidon/wallet-sdk";

const PXE_URL = "http://localhost:8080";

export function Example() {
	const handleClick = async () => {
		const pxe = createPXEClient(PXE_URL);
		console.log("Clicked!");
		const sdk = new ShieldswapWalletSdk(pxe);
		console.log("sdk: ", sdk);
		const account = await sdk.connect();
		console.log("account: ", account);
	};

	return (
		<Stack align="center" justify="space-between" gap="md" mt={100}>
			<Text size="lg">Example App for Obsidon Wallet</Text>
			<Button onClick={handleClick}>Connect</Button>
		</Stack>
	);
}
