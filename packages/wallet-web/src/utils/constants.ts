// Mostly for testing purposes
import { createPXEClient } from "@aztec/aztec.js";
import { ethers } from "ethers";
import { Shield, ShieldOff } from "lucide-react";
import { ShieldPlus } from "lucide-react";
import { Send } from "lucide-react";

export const L1_LOKAL_PRIVATE_kEY =
  "ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

export const MNEMONIC =
  "test test test test test test test test test test test junk";

export const LOCAL_ETH_URL = "http://localhost:8545";

export const ETH_ADDRESS = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
export const DAI_ADDRESS = "0x6b175474e89094c44da98b954eedeac495271d0f";
export const WETH_ADDRESS = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
export const USDC_ADDRESS = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";

// https://etherscan.io/address/0x748de14197922c4ae258c7939c7739f3ff1db573
export const impersonatedL1Addr = "0x748dE14197922c4Ae258c7939C7739f3ff1db573";

export const ethWallet = new ethers.Wallet(
  L1_LOKAL_PRIVATE_kEY,
  new ethers.JsonRpcProvider(LOCAL_ETH_URL)
);

export const FUNCTION_SELECTORS = (selector: string) => {
  switch (selector) {
    case "0x27e740b2":
      return "PUBLIC_TRANSFER";
    case "0x40c10f19":
      return "PRIVATE_TRANSFER";
    case "0x40c10f39":
      return "SHIELD";
    case "0x40c10119":
      return "UNSHIELD";
    default:
      return selector;
  }
};

export const PXE_URL = "http://localhost:8080/";
export const pxe = createPXEClient(PXE_URL);
export const EXPLORER_URL = "https://aztecscan.xyz/tx/";

export const tabsInAssetDetails = [
  {
    id: "send",
    label: "Send",
    icon: Send,
  },
  {
    id: "shield",
    label: "Shield",
    icon: Shield,
  },
  {
    id: "unshield",
    label: "Unshield",
    icon: ShieldOff,
  },
];
