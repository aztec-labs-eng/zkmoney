import { useState, useEffect } from "react";
import { Modal, Stack, Checkbox, Text } from "@mantine/core";
import { AccountStorage } from "../../backend";
import { shortenAddress } from "../../utils";
import { CompleteAddress } from "@aztec/circuits.js";

type AccountSwitchProps = {
	opened: boolean;
	onClose: () => void;
	onAccountChange: (index: number) => void;
	isDarkTheme: boolean;
};

export function AccountSwitch({
	opened,
	onClose,
	onAccountChange,
	isDarkTheme,
}: AccountSwitchProps) {
	// const [addresses, setAccounts] = useState<AccountState[]>([]);
	const [addresses, setAddresses] = useState<string[]>([]);
	const [currentIndex, setCurrentIndex] = useState<number | null>(null);

	useEffect(() => {
		const accountStorage = new AccountStorage();
		const loadedAccounts = accountStorage.getAccounts();
		const addresses = loadedAccounts.map((acc) =>
			CompleteAddress.fromString(acc.address.toString()).toString()
		);
		console.log("addresses in AccountSwitch: ", addresses);
		setAddresses(addresses);
		const index = accountStorage.getcurrentIndex();
		console.log("index in AccountSwitch: ", index);
		setCurrentIndex(index);
	}, [opened]);

	const handleCheckboxChange = (index: number) => {
		if (index === currentIndex) return;
		onAccountChange(index);
		onClose();
	};

	return (
		<Modal opened={opened} onClose={onClose} title="Switch Account">
			{addresses.length === 0 ? (
				<Text>No accounts available.</Text>
			) : (
				<Stack>
					{addresses.map((address, index) => (
						<Checkbox
							key={address}
							label={shortenAddress(address)}
							checked={index === currentIndex}
							disabled={index === currentIndex}
							style={{
								opacity: index === currentIndex ? 0.8 : 1,
							}}
							onChange={() => handleCheckboxChange(index)}
						/>
					))}
				</Stack>
			)}
		</Modal>
	);
}
