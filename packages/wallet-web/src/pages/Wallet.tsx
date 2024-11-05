import { useEffect, useState } from "react";
import { Box, Text, Group, Stack, Button } from "@mantine/core";
import { AztecAddress } from "@aztec/circuits.js";
import { TokenContract } from "@aztec/noir-contracts.js/Token";
import { IconReload } from "@tabler/icons-react";
import { useWeb3Auth } from "@web3auth/modal-react-hooks";

import { shortenAddress, MainBoxStyle, getTestAccounts } from "src/utils";
import { CopyButtonIcon, AccountSwitch } from "src/components";
import { useAccount } from "src/hooks";

type WalletProps = {
	isDarkTheme: boolean;
};

export function Wallet(props: WalletProps) {
	const { web3Auth, provider } = useWeb3Auth();
	const { account, createAccount, switchAccount } = useAccount();
	console.log("account in Wallet page: ", account?.getAddress().toString());
	const [address, setAddress] = useState("");
	const [balance, setBalance] = useState<number>(0);
	const [loading, setLoading] = useState<boolean>(false);
	const [modalOpen, setModalOpen] = useState<boolean>(false);
	const TOKEN_ADDRESS =
		"0x1be76c4cb991a0a8d372ee2a53f8f72db8bed356436db954fa774eac8cd23881";

	const getBalance = async () => {
		if (!account) return;
		console.log("getBalance...");
		const accs = await getTestAccounts();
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

	const handleSetAddress = () => {
		if (account) {
			setAddress(account.getAddress().toString());
		}
	};

	useEffect(() => {
		handleSetAddress();
	}, [account]);

	const handleFaucet = async () => {
		if (!account) return;
		setLoading(true);
		const accs = await getTestAccounts();

		let tokenContract;
		try {
			tokenContract = await TokenContract.at(
				AztecAddress.fromString(TOKEN_ADDRESS),
				accs[0]
			);
		} catch (e) {
			console.log("e: ", e);
			tokenContract = (
				await TokenContract.deploy(
					accs[0],
					accs[0].getAddress(),
					"Test",
					"TEST",
					18
				)
					.send()
					.wait()
			).contract;

			console.log("tokenContract: ", tokenContract.address.toString());
		}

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

	const handleWeb3AuthLogin = async () => {
		await web3Auth?.connect();
	};

	const handleAccountChange = (index: number) => {
		console.log("handleAccountChange...");
		console.log("index: ", index);
		switchAccount(index);
		setModalOpen(false);
		handleSetAddress();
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
							<Button onClick={handleCreateAccount}>create new account</Button>
						</>
					) : (
						<>
							{web3Auth && provider ? (
								<Button onClick={handleCreateAccount}>create account</Button>
							) : web3Auth && !provider ? (
								<Button onClick={handleWeb3AuthLogin}>Login</Button>
							) : null}
						</>
					)}

					<Button mt={10} onClick={() => setModalOpen(true)}>
						Switch Account
					</Button>

					<AccountSwitch
						opened={modalOpen}
						onClose={() => setModalOpen(false)}
						onAccountChange={handleAccountChange}
						isDarkTheme={props.isDarkTheme}
					/>
					{loading && <Text>Loading...</Text>}
				</Stack>
			</Box>
		</>
	);
}
