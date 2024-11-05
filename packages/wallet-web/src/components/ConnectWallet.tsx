import { Button, Group, Text, Stack, Box, Checkbox } from "@mantine/core";
import React, { useEffect, useState } from "react";
import { CompleteAddress } from "@aztec/circuits.js";
import {
	RpcQueueRequest,
	AccountStorage,
	RequestAccountsParams,
} from "src/backend";
import { PopUpBoxStayle, shortenAddress } from "src/utils";

type ConnectWalletProps = {
	isDarkTheme: boolean;
	currentRequest: RpcQueueRequest;
	accountStorage: AccountStorage;
	onConfirm: (extraParams: RequestAccountsParams) => void;
	onReject: () => void;
};

export function ConnectWallet(props: ConnectWalletProps) {
	const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
	console.log("selectedIndex in ConnectWallet: ", selectedIndex);
	const [accounts, setAccounts] = useState<
		| {
				id: number;
				address: string;
		  }[]
		| null
	>(null);

	useEffect(() => {
		const accountAddrs = props.accountStorage
			.getAccounts()
			.map((acc, index) => ({
				id: index,
				address: CompleteAddress.fromString(
					acc.address.toString()
				).address.toString(),
			}));
		setAccounts(accountAddrs);
		const index = props.accountStorage.getcurrentIndex();
		console.log("index in AccountSwitch: ", index);
		setSelectedIndex(index);
	}, [props]);

	const handleSelect = (id: number) => {
		setSelectedIndex(id);
	};

	const handleConfirm = () => {
		console.log("handleConfirm...");
		console.log("selectedIndex: ", selectedIndex);

		// TODO: this doesn't make any effect on wallet side.
		// should be reflected as soon as. no idea how yet.
		props.accountStorage.setCurrentIndex(selectedIndex);
		props.onConfirm({
			index: selectedIndex,
		});
	};

	const handleReject = () => {
		props.onReject();
	};

	return (
		<Box style={PopUpBoxStayle(props.isDarkTheme)}>
			<Stack mt={30} gap="xl" align="center">
				<Text size="30px">Obsidion Wallet</Text>
				<Text size="20px">Select accounts and confirm connection</Text>
				<Stack
					align="center"
					px={40}
					py={20}
					style={{
						backgroundColor: "white",
						borderRadius: "10px",
						border: "1px rgba(128, 128, 128, 0.5)",
						boxShadow: "rgb(0 0 0 / 8%) 0rem 0.37rem 0.62rem",
					}}
				>
					{accounts && accounts.length !== 0 && (
						<Stack my={10} gap="xs" align="flex-start">
							{/* TODO: add account name / label */}
							{accounts.map((account) => (
								<React.Fragment key={account.id}>
									<Group align="center">
										<Checkbox
											// key={account.id}
											label={shortenAddress(account.address)}
											checked={account.id === selectedIndex}
											style={{
												opacity: account.id !== selectedIndex ? 0.8 : 1,
											}}
											onChange={() => handleSelect(account.id)}
										/>
									</Group>
								</React.Fragment>
							))}
						</Stack>
					)}
				</Stack>
			</Stack>

			<Group
				px={50}
				pb={20}
				justify="space-between"
				style={{ position: "absolute", bottom: 0, width: "100%" }}
			>
				<Button
					size="lg"
					color="red"
					onClick={handleReject}
					style={{ width: "140px" }}
				>
					Reject
				</Button>
				<Button
					size="lg"
					style={{ width: "140px" }}
					color="blue"
					onClick={handleConfirm}
				>
					Confirm
				</Button>
			</Group>
		</Box>
	);
}

export default ConnectWallet;
