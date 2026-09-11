// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Script} from "forge-std/Script.sol";
import {console} from "forge-std/console.sol";

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IUniversalRouter} from "@uniswap/universal-router/contracts/interfaces/IUniversalRouter.sol";
import {SettlementEscrowFactory} from "../src/SettlementEscrowFactory.sol";

/// @notice Deploys `SettlementEscrowFactory` (which self-deploys its `SettlementEscrow` implementation) against the
///         canonical mainnet addresses oxide's own routes pin: DAI in, USDC out, through the UniversalRouter. The
///         factory address reaches the invoice-scanner as `INVOICE_SCANNER_SETTLEMENT_ESCROW_FACTORY`; nothing else
///         holds it.
///
/// @dev    forge script script/DeploySettlementEscrowFactory.s.sol:DeploySettlementEscrowFactory \
///           --rpc-url "$L1_RPC_URL" --account <deployer> --broadcast --verify
contract DeploySettlementEscrowFactory is Script {
  IERC20 internal constant DAI = IERC20(0x6B175474E89094C44Da98b954EedeAC495271d0F);
  address internal constant USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
  IUniversalRouter internal constant UNISWAP_UNIVERSAL_ROUTER =
    IUniversalRouter(0x66a9893cC07D91D95644AEDD05D03f95e1dBA8Af);

  function run() external returns (SettlementEscrowFactory factory) {
    vm.startBroadcast();
    factory = new SettlementEscrowFactory(DAI, USDC, UNISWAP_UNIVERSAL_ROUTER);
    vm.stopBroadcast();

    console.log("SettlementEscrowFactory         ", address(factory));
    console.log("  SettlementEscrow implementation", factory.IMPLEMENTATION());
  }
}
