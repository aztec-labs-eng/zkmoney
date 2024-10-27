import { useEffect, useState } from "react";
import { Box, Text, Group, Stack, Button } from "@mantine/core";
import { pxe, shortenAddress } from "../utils";
// import { useBalance, useAddress, useGetL2Tokens } from "../hooks";
// import { CopyButtonIcon, ManageToken, Faucet, TokenList } from "../components";
import { CopyButtonIcon, Faucet } from "../components";
// import { Token } from '@abstract-crypto/aztec-snap-lib';
// import { useAppContext } from "../contexts";
import { MainBoxStyle } from "../styles/styles";
import { useAccount } from "../hooks";
import { KernelAccountContract } from "../sdk/contracts/KernelAccount";
import { useDeployModules } from "../hooks/useDeployModules";
// import { EcdsaP256ModuleContract } from "../sdk/artifacts/EcdsaP256Module";
import { WebauthnModuleContract } from "../sdk/contracts/WebauthnModule";
import { AccountStorage } from "../backend/account";

type WalletProps = {
	isDarkTheme: boolean;
};

export function Wallet(props: WalletProps) {
	const { getEcdsaP256Module } = useDeployModules();
	const { account, createAccount } = useAccount();
	console.log("account in Wallet page: ", account);
	const [address, setAddress] = useState("");
	// const { l2Tokens, fetchTokens, updateTokenBalances } = useGetL2Tokens();
	const [selectedTokenId, setSelectedTokenId] = useState(0);
	// const [token, setToken] = useState<Token | null>(null);
	// const { getL2Balance } = useBalance();
	const [isManageTokenOpen, setIsManageTokenOpen] = useState(false);

	const handleOpenManageToken = (open: boolean, tokenId: number) => {
		setSelectedTokenId(tokenId);
		setIsManageTokenOpen(open);
	};

	useEffect(() => {
		if (account) {
			setAddress(account.getAddress().toString());
		}

		///

		///
	}, [account]);

	// console.log("snapWallet walet: ", snapWallet);

	// useEffect(() => {
	// 	console.log("ehere");
	// if (address && snapWallet && l2Tokens.length !== 0) {
	// 	setToken(l2Tokens[selectedTokenId]);
	// }
	// }, [l2Tokens, selectedTokenId, address, snapWallet]);

	// console.log("l2Tokens: ", l2Tokens);

	const handleShowBalance = (pub: boolean): string => {
		let balance = "0";
		let symbol = "ETH";
		// if (token) {
		// 	const _balance = pub ? token.pubBalance : token.priBalance;
		// 	if (_balance) {
		// 		balance = (_balance / 10 ** token.decimals).toFixed(2);
		// 	}
		// 	symbol = token.symbol ? token.symbol : symbol;
		// }

		return balance + " " + symbol;
	};

	const test = async () => {
		if (!account) {
			console.log("test: account is null");
			return;
		}
		const authenticatorContract = await getEcdsaP256Module();
		if (!authenticatorContract) {
			console.log("test: authenticatorContract is null");
			return;
		}

		const moduleContract = await WebauthnModuleContract.at(
			authenticatorContract.address,
			account
		);

		const pubkey = new AccountStorage().getAccounts()[0].signKeyConfig
			.webauthnData.pubkey;
		console.log("pubkey: ", pubkey);

		const pubkeyUint8Array: number[] =
			Array.from(Buffer.from(pubkey, "hex")) || [];

		console.log("pubkeyUint8Array: ", pubkeyUint8Array);

		const ret = await moduleContract.methods
			.set_new_public_key(
				pubkeyUint8Array.slice(0, 32),
				pubkeyUint8Array.slice(32, 64)
			)
			.send()
			.wait();

		console.log("ret: ", ret);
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
						<Button onClick={test}>send test tx</Button>
					) : (
						<Button onClick={handleCreateAccount}>create account</Button>
					)}
					{/* <Button onClick={test}>get account</Button> */}

					{/* <Stack align="center" mt={15} gap={3}>
						<Group gap={50}>
							<Stack align="center">
								<Text mb={-15} style={{ ...textTextStyle, opacity: "50%" }}>
									public balance
								</Text>
								<Text style={{ ...textTextStyle, fontSize: "35px" }} size="xl">
									{handleShowBalance(true)}
								</Text>
							</Stack>
							<Stack align="center">
								<Text mb={-15} style={{ ...textTextStyle, opacity: "50%" }}>
									private balance
								</Text>
								<Text style={{ ...textTextStyle, fontSize: "35px" }} size="xl">
									{handleShowBalance(false)}
								</Text>
							</Stack>
						</Group>
					</Stack> */}
					{/* {token && isManageTokenOpen ? (
						<ManageToken
							isDarkTheme={props.isDarkTheme}
							token={token}
							address={address}
							updateTokenBalances={updateTokenBalances}
							handleOpenManageToken={handleOpenManageToken}
						/>
					) : (
						<TokenList
							isDarkTheme={props.isDarkTheme}
							tokens={l2Tokens}
							handleOpenManageToken={handleOpenManageToken}
						/>
					)} */}
				</Stack>
			</Box>
			{/* <Faucet
				address={address}
				tokens_len={l2Tokens.length}
				getBalance={getL2Balance}
				updateTokenBalances={updateTokenBalances}
				fetchTokens={fetchTokens}
			/> */}
		</>
	);
}
