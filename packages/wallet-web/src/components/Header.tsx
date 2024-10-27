import { Group, Text, Button, Anchor } from "@mantine/core";
import { IconSun, IconMoonFilled } from "@tabler/icons-react";
import { imgGithub, imgGithubWhite } from "../assets";
import { useNavigate, useLocation } from "react-router-dom";
import { useEffect, useState } from "react";
import { useAccount } from "../hooks";
import { WalletServerState } from "../backend/state";
import { createPXEClient } from "@aztec/aztec.js";
import { PXE_URL } from "../utils";
import { AccountStorage } from "../backend/account";

type HeaderProps = {
	isDarkTheme: boolean;
	toggleTheme: () => void;
};

export function Header(props: HeaderProps) {
	const location = useLocation();
	// const { account, createAccount, removeAccount } = useAccount();
	const navigate = useNavigate();
	const [menuId, setMenuId] = useState(0);
	console.log("location.pathname: ", location.pathname);

	useEffect(() => {
		if (menuId == 0) {
			let newMenuId = 0;
			if (location.pathname == "/bridge") {
				newMenuId = 1;
			} else if (location.pathname == "/swap") {
				newMenuId = 2;
			} else if (location.pathname == "/setting") {
				newMenuId = 3;
			}
			setMenuId(newMenuId);
		}
	}, [location, menuId]);

	const menuTextStyle = (_menuId: number) => {
		console.log("isDarkTheme in header: ", props.isDarkTheme);
		return {
			color: props.isDarkTheme ? "white" : "black",
			opacity: menuId == _menuId ? "100%" : "50%",
			fontSize: "18px",
			cursor: "pointer",
		};
	};

	const handleNavigate = (menu_id: number) => {
		setMenuId(menu_id);
		navigate(
			menu_id == 0
				? "/"
				: menu_id == 1
				? "/bridge"
				: menu_id == 2
				? "/swap"
				: menu_id == 3
				? "/setting"
				: "/"
		);
	};

	const BottunStyle = {
		marginRight: "35px",
		color: props.isDarkTheme ? "black" : "white",
		backgroundColor: props.isDarkTheme ? "#D5C8F1" : "#35194D",
	};

	return (
		<Group py={20} justify="space-between">
			<Text
				size="25px"
				ml={35}
				c={props.isDarkTheme ? "white" : "black"}
				style={{ fontFamily: "Verdana, sans-serif" }}
			>
				Obsidon(Demo)
			</Text>
			<Group gap={30} mt={5}>
				<Text style={menuTextStyle(0)} onClick={() => handleNavigate(0)}>
					Home
				</Text>
				<Text style={menuTextStyle(1)} onClick={() => handleNavigate(1)}>
					Bridge
				</Text>
				<Text style={menuTextStyle(2)} onClick={() => handleNavigate(2)}>
					Swap
				</Text>
				<Text style={menuTextStyle(3)} onClick={() => handleNavigate(3)}>
					Setting
				</Text>
			</Group>

			<Group gap={30}>
				<Anchor
					pt={7}
					mr={-3}
					href="https://github.com/porco-rosso-j/aztec-modular-smart-account"
					target="_blank"
					rel="noreferrer"
				>
					<img
						src={props.isDarkTheme ? imgGithubWhite : imgGithub}
						alt="github"
						style={{
							width: 25,
							height: 25,
						}}
					/>
				</Anchor>
				{props.isDarkTheme ? (
					<IconSun
						style={{ color: "white" }}
						onClick={() => {
							props.toggleTheme();
						}}
					/>
				) : (
					<IconMoonFilled
						style={{ color: "black" }}
						onClick={() => {
							props.toggleTheme();
						}}
					/>
				)}
				{/* {!account ? (
					<Button style={BottunStyle} onClick={() => createAccount()}>
						Log-in
					</Button>
				) : (
					<Button style={BottunStyle} onClick={() => removeAccount()}>
						Log-out
					</Button>
				)} */}
			</Group>
		</Group>
	);
}
