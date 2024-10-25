import { useState } from "react";
import {
	Box,
	Text,
	Stack,
	Button,
	TextInput,
	Menu,
	Image,
} from "@mantine/core";
import { ArrowsDownUp, ChevronDown } from "tabler-icons-react";
import { MainBoxStyle } from "../styles/styles";

type SettingProps = {
	isDarkTheme: boolean;
};

export function Setting(props: SettingProps) {
	const [txHash, setTxHash] = useState<string>("");
	const [errorMessage, setErrorMessage] = useState<string>("");
	const [loading, setLoading] = useState<boolean>(false);

	const textTextStyle = {
		color: props.isDarkTheme ? "white" : "black",
		TextAlign: "center",
	};

	return (
		<>
			<Box style={MainBoxStyle(props.isDarkTheme)}>
				<Stack
					align="center"
					justify="space-between"
					gap="md"
					style={{ height: "500px" }}
				>
					<Text style={textTextStyle} size="30px">
						Setting
					</Text>
				</Stack>
			</Box>
		</>
	);
}
