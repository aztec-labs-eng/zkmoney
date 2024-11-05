import { Button, Group, Text, Stack, Box, Checkbox } from "@mantine/core";
import { useEffect, useState } from "react";
import { CompleteAddress } from "@aztec/circuits.js";
import {
	RpcQueueRequest,
	AccountStorage,
	RequestAccountsParams,
} from "../backend";
import { PopUpBoxStayle, shortenAddress } from "../utils";

type ConnectWalletProps = {
	isDarkTheme: boolean;
	currentRequest: RpcQueueRequest;
	onConfirm: (extraParams: RequestAccountsParams) => void;
	onReject: () => void;
	// display info
};

export function ConnectWallet(props: ConnectWalletProps) {
	const [selectedIDs, setSelectedIDs] = useState<number[] | null>(null);
	const [accounts, setAccounts] = useState<
		| {
				id: number;
				address: string;
		  }[]
		| null
	>(null);

	useEffect(() => {
		const accountStorage = new AccountStorage();
		const accountAddrs = accountStorage.getAccounts().map((acc, index) => ({
			id: index + 1,
			address: CompleteAddress.fromString(
				acc.address.toString()
			).address.toString(),
		}));
		setAccounts(accountAddrs);
	}, []);

	const handleSelect = (id: number) => {
		setSelectedIDs((prev) => [...(prev || []), id]);
	};

	const handleConfirm = () => {
		console.log("handleConfirm...");
		props.onConfirm({
			connectedIndexes: selectedIDs || [],
			appUrl: props.currentRequest.requesterId,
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
								<>
									<Group key={account.id} align="center">
										<Checkbox onChange={() => handleSelect(account.id)} />
										<Text>{shortenAddress(account.address)}</Text>
									</Group>
									{/* <Divider my="sm" /> */}
								</>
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
