// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {IERC20} from "@oz/token/ERC20/IERC20.sol";
import {TestERC20} from "@aztec/mock/TestERC20.sol";
import {Inbox} from "@aztec/core/messagebridge/Inbox.sol";
import {IRegistry} from "@aztec/governance/interfaces/IRegistry.sol";
import {IVerifier} from "@aztec/core/interfaces/IVerifier.sol";
import {OxidePortal} from "@core/OxidePortal.sol";
import {ITeeRegistry} from "@core/interfaces/ITeeRegistry.sol";
import {IOxidePortal} from "@core/interfaces/IOxidePortal.sol";
import {ForwardingTable} from "@periphery/ForwardingTable.sol";
import {IForwardingTable} from "@periphery/interfaces/IForwardingTable.sol";
import {DepositSIPAFactory} from "@periphery/DepositSIPAFactory.sol";
import {PortalDepositAdapter} from "@periphery/adapters/PortalDepositAdapter.sol";
import {DeployAndSweep} from "@test/flexible-sipa/FlexibleSIPAFixture.sol";
import {GolfedSIPAFactory} from "@test/flexible-sipa/GolfedSIPA.sol";
import {ReadableDelegatedSIPA} from "@test/flexible-sipa/ReadableDelegatedSIPA.sol";

contract TestnetRollup {
  address internal inbox;

  function setInbox(address _inbox) external {
    require(inbox == address(0), "inbox is set");
    inbox = _inbox;
  }

  function getInbox() external view returns (address) {
    return inbox;
  }

  function getOutbox() external pure returns (address) {
    return address(0);
  }

  function getRollup(uint256) external view returns (address) {
    return address(this);
  }
}

contract TestnetPortalFactory {
  bytes32 public constant pendingL2Token = bytes32(uint256(0xb12d6e));

  function create(IERC20 _token, address _registry, uint256 _version) external returns (OxidePortal) {
    return new OxidePortal(
      ITeeRegistry(address(0)),
      _token,
      IRegistry(_registry),
      _version,
      OxidePortal.RefundVerifiers({
        frozenNotes: IVerifier(address(0)),
        frozenDeposits: IVerifier(address(0)),
        unprocessedDeposit: IVerifier(address(0))
      }),
      1e30,
      1e24,
      1e30
    );
  }
}

contract TestnetPool {
  uint256 public rate = 1e18;

  function setRate(uint256 _rate) external {
    rate = _rate;
  }

  function swap(IERC20 _tokenIn, IERC20 _tokenOut, uint256 _amountIn, uint256 _minOut) external returns (uint256 out) {
    _tokenIn.transferFrom(msg.sender, address(this), _amountIn);
    out = (_amountIn * rate) / 1e18;
    require(out >= _minOut, "below the minimum");
    _tokenOut.transfer(msg.sender, out);
  }
}

contract TestnetSwapHelper {
  function swapAll(TestnetPool _pool, IERC20 _tokenIn, IERC20 _tokenOut, uint256 _minRate) external {
    uint256 amount = _tokenIn.balanceOf(address(this));
    _tokenIn.approve(address(_pool), amount);
    _pool.swap(_tokenIn, _tokenOut, amount, (amount * _minRate) / 1e18);
  }
}

contract DeploySIPATestnetStack is Script {
  uint256 internal constant ROLLUP_VERSION = 7;
  address internal constant JAR = address(0x7AB1E);
  bytes32 internal constant RECIPIENT = bytes32(uint256(0x1234));

  TestERC20 internal dai;
  TestERC20 internal usdt;
  OxidePortal internal portal;
  DepositSIPAFactory internal depositFactory;

  function run() external {
    vm.startBroadcast();
    address deployer = msg.sender;
    _deployCore(deployer);
    _deployPrototypes();
    _seed(deployer);
    vm.stopBroadcast();
    console2.log("ADDR feeJar", JAR);
    console2.log("ADDR sweeper", deployer);
  }

  function _deployCore(address _deployer) internal {
    dai = new TestERC20("Test DAI", "tDAI", _deployer);
    usdt = new TestERC20("Test USDT", "tUSDT", _deployer);
    TestnetRollup rollup = new TestnetRollup();
    Inbox inbox = new Inbox(address(rollup), IERC20(address(dai)), ROLLUP_VERSION, 512);
    rollup.setInbox(address(inbox));
    portal = new TestnetPortalFactory().create(IERC20(address(dai)), address(rollup), ROLLUP_VERSION);

    ForwardingTable table = new ForwardingTable(
      IForwardingTable.ConstructorArgs({
        owner: _deployer, rollupVersion: ROLLUP_VERSION, beneficiary: JAR, rows: new IForwardingTable.InitialRow[](0)
      })
    );
    depositFactory = new DepositSIPAFactory(table);
    IForwardingTable.FactoryFees[] memory fees = new IForwardingTable.FactoryFees[](1);
    fees[0] =
      IForwardingTable.FactoryFees({sipaFactory: address(depositFactory), beneficiaryFee: 15e16, sweepTip: 25e16});
    table.addRow(address(dai), IOxidePortal(address(portal)), fees);
    console2.log("ADDR dai", address(dai));
    console2.log("ADDR usdt", address(usdt));
    console2.log("ADDR portal", address(portal));
    console2.log("ADDR inbox", address(inbox));
    console2.log("ADDR depositFactory", address(depositFactory));
  }

  function _deployPrototypes() internal {
    console2.log("ADDR deployAndSweep", address(new DeployAndSweep()));
    console2.log("ADDR golfedFactory", address(new GolfedSIPAFactory()));
    console2.log("ADDR readableImplementation", address(new ReadableDelegatedSIPA()));
    console2.log("ADDR portalDepositAdapter", address(new PortalDepositAdapter()));
    TestnetPool pool = new TestnetPool();
    dai.mint(address(pool), 1_000_000 ether);
    console2.log("ADDR pool", address(pool));
    console2.log("ADDR swapHelper", address(new TestnetSwapHelper()));
  }

  function _seed(address _deployer) internal {
    dai.mint(_deployer, 1_000_000 ether);
    usdt.mint(_deployer, 1_000_000 ether);
    dai.mint(JAR, 1);
    dai.approve(address(portal), 5 ether);
    portal.deposit(RECIPIENT, 5 ether);
  }
}
