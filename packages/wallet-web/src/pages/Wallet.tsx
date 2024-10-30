import { useEffect, useState } from "react";
import { Box, Text, Group, Stack, Button } from "@mantine/core";
import { pxe, shortenAddress } from "../utils";
import { CopyButtonIcon } from "../components";
import { MainBoxStyle } from "../styles/styles";
import { useAccount } from "../hooks";
import { AztecAddress } from "@aztec/circuits.js";
import { TokenContract } from "@aztec/noir-contracts.js/Token";
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing";
import { IconReload } from "@tabler/icons-react";

type WalletProps = {
	isDarkTheme: boolean;
};

export function Wallet(props: WalletProps) {
	const { account, createAccount } = useAccount();
	console.log("account in Wallet page: ", account);
	const [address, setAddress] = useState("");
	const [balance, setBalance] = useState<number>(0);
	const [loading, setLoading] = useState<boolean>(false);
	const TOKEN_ADDRESS =
		"0x237efd347df63670866e46b0a1eb9d6590e454c6617d1fd0f3de88706385426a";

	const getBalance = async () => {
		if (!account) return;
		console.log("getBalance...");
		const accs = await getDeployedTestAccountsWallets(pxe);
		const tokenContract = await TokenContract.at(
			AztecAddress.fromString(TOKEN_ADDRESS),
			accs[0]
		);
		const balance = await tokenContract.methods
			.balance_of_public(account.getAddress())
			.simulate();
		console.log("balance: ", balance.toString());
		setBalance(Number(balance));
	};

	useEffect(() => {
		getBalance();
	});

	useEffect(() => {
		if (account) {
			setAddress(account.getAddress().toString());
		}
	}, [account]);

	const handleFaucet = async () => {
		if (!account) return;
		setLoading(true);
		const accs = await getDeployedTestAccountsWallets(pxe);
		const tokenContract = await TokenContract.at(
			AztecAddress.fromString(TOKEN_ADDRESS),
			accs[0]
		);

		const tx = await tokenContract.methods
			.mint_public(account?.getAddress(), 100)
			.send()
			.wait();

		console.log("tx: ", tx.txHash.toString());

		getBalance();
		setLoading(false);
	};

	const handleCreateAccount = async () => {
		console.log("handleCreateAccount...");
		createAccount();
	};

	const textTextStyle = {
		color: props.isDarkTheme ? "white" : "black",
		TextAlign: "center",
	};

	return (
		<>
			<Box style={MainBoxStyle(props.isDarkTheme)}>
				<Stack align="center" gap="md">
					<Stack gap={1}>
						<Group>
							<Text mr={-5} style={textTextStyle} size="lg">
								{address ? shortenAddress(address) : "No Address Found"}
							</Text>
							<CopyButtonIcon address={address || ""} />
						</Group>
					</Stack>
					{account ? (
						<>
							<Group>
								<Text size="lg">Balance: {balance.toString()}</Text>
								<IconReload color="grey" onClick={getBalance} />
							</Group>

							<Button mt={10} onClick={handleFaucet}>
								Faucet
							</Button>
						</>
					) : (
						<Button onClick={handleCreateAccount}>create account</Button>
					)}
					{loading && <Text>Loading...</Text>}
				</Stack>
			</Box>
		</>
	);
}
