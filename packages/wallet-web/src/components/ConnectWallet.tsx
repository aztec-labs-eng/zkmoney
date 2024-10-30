import { Button, Group, Text, Stack, Box } from "@mantine/core";
import { PopUpBoxStayle } from "../styles/styles";

type ConnectWalletProps = {
	isDarkTheme: boolean;
	onConfirm: () => void;
	onReject: () => void;
	// display info
};

export function ConnectWallet(props: ConnectWalletProps) {
	const handleConfirm = () => {
		console.log("handleConfirm...");
		props.onConfirm();
	};

	const handleReject = () => {
		props.onReject();
	};

	return (
		<Box style={PopUpBoxStayle(props.isDarkTheme)}>
			<Stack mt={30} gap="xl" align="center">
				<Text size="30px">Obsidion Wallet</Text>
				<Text size="20px">Confirm connection</Text>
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
