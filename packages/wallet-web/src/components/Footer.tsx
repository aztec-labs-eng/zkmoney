import { Group, Text } from "@mantine/core";
import { AztecDark, AztecLight } from "src/assets";

type FooterProps = {
	isDarkTheme: boolean;
};
export function Footer(props: FooterProps) {
	const menuTextStyle = (_menuId: number) => {
		return {
			color: props.isDarkTheme ? "white" : "black",
			opacity: "50%",
			fontSize: "15px",
			cursor: "pointer",
		};
	};

	return (
		<Group
			mt={60}
			pb={20}
			justify="center"
			style={{
				bottom: 0,
				left: 0,
				right: 0,
			}}
		>
			<Text mr={-6} style={menuTextStyle}>
				Powered by
			</Text>
			<img
				src={props.isDarkTheme ? AztecLight : AztecDark}
				style={{ width: 80, height: 80 }}
			/>
		</Group>
	);
}
