// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {DAI, USDT} from "@periphery/MainnetAddresses.sol";
import {THREE_POOL} from "@periphery/ThreePoolLib.sol";
import {SwapOnDepositLib} from "@periphery/SwapOnDepositLib.sol";
import {PortalDepositAdapter} from "@periphery/adapters/PortalDepositAdapter.sol";
import {IOxidePortal} from "@core/interfaces/IOxidePortal.sol";
import {IForwardingTable} from "@periphery/interfaces/IForwardingTable.sol";
import {ISIPA} from "@periphery/interfaces/ISIPA.sol";
import {ISIPAFactory} from "@periphery/interfaces/ISIPAFactory.sol";
import {DaiRelayForkFixture} from "@test/fork/DaiRelayForkFixture.sol";
import {ForwardingTableFixture} from "@test/helpers/ForwardingTableFixture.sol";

interface Vm7702 {
  struct SignedDelegation {
    uint8 v;
    bytes32 r;
    bytes32 s;
    uint64 nonce;
    address implementation;
  }

  function signAndAttachDelegation(address implementation, uint256 privateKey)
    external
    returns (SignedDelegation memory);
}

interface VmCooling {
  function cool(address) external;
}

contract SIPASwapHelper {
  function settle(address _token) external {
    SwapOnDepositLib.settle(_token);
  }
}

contract DeployAndSweep {
  function run(
    ISIPAFactory _factory,
    bytes32 _recoveryCommitment,
    address _token,
    address _relayer,
    bytes calldata _intentData
  ) external {
    address clone = _factory.deploySIPA(keccak256(_intentData), _recoveryCommitment, true);
    ISIPA(clone).sweep(_token, _relayer, _intentData, "");
  }
}

abstract contract FlexibleSIPAFixture is DaiRelayForkFixture {
  uint256 internal constant DEPOSIT = 100 ether;
  uint256 internal constant FEE = 15e16;
  uint256 internal constant TIP = 25e16;
  bytes32 internal constant RECIPIENT = bytes32(uint256(0x1234));
  bytes32 internal constant RECOVERY_COMMITMENT = bytes32(uint256(1));
  uint256 internal constant USDT_DEPOSIT = 100e6;
  uint256 internal constant USDT_MIN_DAI_OUT = 99 ether;

  uint256 internal sipaKeyPk;
  address internal sipaKey;
  address internal feeJar = TABLE_BENEFICIARY;
  address internal sweeper = makeAddr("flexibleSweeper");
  DeployAndSweep internal deployAndSweep;
  PortalDepositAdapter internal portalDepositAdapter;
  SIPASwapHelper internal swapHelper;

  function setUp() public virtual override {
    super.setUp();
    deployAndSweep = new DeployAndSweep();
    portalDepositAdapter = new PortalDepositAdapter();
    swapHelper = new SIPASwapHelper();
    (sipaKey, sipaKeyPk) = makeAddrAndKey("sipaKey");
    _dealDai(feeJar, 1);
    _dealDai(sweeper, 1);
  }

  function _variantContracts() internal view virtual returns (address[] memory) {
    return new address[](0);
  }

  function _cool(address _sipa) internal {
    VmCooling cooler = VmCooling(address(vm));
    if (_sipa.code.length > 0) cooler.cool(_sipa);
    address[11] memory shared = [
      address(sipaFactories.deposit),
      sipaFactories.deposit.IMPLEMENTATION(),
      address(forwardingTable),
      address(portal),
      address(portal.INBOX()),
      address(deployAndSweep),
      address(DAI),
      address(USDT),
      address(THREE_POOL),
      address(portalDepositAdapter),
      address(swapHelper)
    ];
    for (uint256 i = 0; i < shared.length; i++) {
      cooler.cool(shared[i]);
    }
    address[] memory variant = _variantContracts();
    for (uint256 i = 0; i < variant.length; i++) {
      cooler.cool(variant[i]);
    }
  }

  function _daiRowFees() internal view override returns (IForwardingTable.FactoryFees[] memory fees) {
    fees = ForwardingTableFixture.standardFees(sipaFactories);
    fees[0].beneficiaryFee = uint128(FEE);
  }

  function _fundClone(uint256 _amount) internal returns (address clone, bytes memory intentData) {
    intentData = abi.encode(RECIPIENT);
    clone = sipaFactories.deposit.predictSIPA(keccak256(intentData), RECOVERY_COMMITMENT, true);
    _dealDai(clone, _amount);
  }

  function _nextBlock() internal {
    vm.warp(block.timestamp + 12);
    vm.roll(block.number + 1);
  }

  function _assertUsdtSwept(address _sipa, uint256 _portalBefore) internal view {
    uint256 credited = DAI_TOKEN.balanceOf(address(portal)) - _portalBefore;
    assertGe(credited, USDT_MIN_DAI_OUT - FEE - TIP, "portal credit");
    assertEq(IERC20(address(USDT)).balanceOf(_sipa), 0, "no usdt is left");
    assertEq(DAI_TOKEN.balanceOf(_sipa), 0, "no dai is left");
    assertEq(DAI_TOKEN.balanceOf(feeJar), 1 + FEE, "fee");
    assertEq(DAI_TOKEN.balanceOf(sweeper), 1 + TIP, "tip");
  }

  function _usdtDepositCalls()
    internal
    view
    returns (address[] memory targets, bytes[] memory data, bool[] memory delegates)
  {
    targets = new address[](4);
    data = new bytes[](4);
    delegates = new bool[](4);
    (targets[0], data[0], delegates[0]) =
    (address(swapHelper), abi.encodeCall(SIPASwapHelper.settle, (address(USDT))), true);
    (targets[1], data[1]) = (address(DAI), abi.encodeCall(IERC20.transfer, (feeJar, FEE)));
    (targets[2], data[2]) = (address(DAI), abi.encodeCall(IERC20.transfer, (sweeper, TIP)));
    (targets[3], data[3], delegates[3]) = _portalDepositCall();
  }

  function _daiDepositCalls()
    internal
    view
    returns (address[] memory targets, bytes[] memory data, bool[] memory delegates)
  {
    targets = new address[](3);
    data = new bytes[](3);
    delegates = new bool[](3);
    (targets[0], data[0]) = (address(DAI), abi.encodeCall(IERC20.transfer, (feeJar, FEE)));
    (targets[1], data[1]) = (address(DAI), abi.encodeCall(IERC20.transfer, (sweeper, TIP)));
    (targets[2], data[2], delegates[2]) = _portalDepositCall();
  }

  function _portalDepositCall() internal view returns (address, bytes memory, bool) {
    return (
      address(portalDepositAdapter),
      abi.encodeCall(PortalDepositAdapter.portalDeposit, (IOxidePortal(address(portal)), type(uint256).max, RECIPIENT)),
      true
    );
  }

  function _packedUsdtDepositAction() internal view returns (bytes memory) {
    (address[] memory targets, bytes[] memory data, bool[] memory delegates) = _usdtDepositCalls();
    return _packedAction(targets, data, delegates);
  }

  function _packedBalanceDepositAction() internal view returns (bytes memory) {
    (address[] memory targets, bytes[] memory data, bool[] memory delegates) = _daiDepositCalls();
    return _packedAction(targets, data, delegates);
  }

  function _packedAction(address[] memory _targets, bytes[] memory _data, bool[] memory _delegates)
    internal
    view
    returns (bytes memory action)
  {
    action = abi.encodePacked(uint40(block.timestamp + 1 hours), sweeper);
    for (uint256 i = 0; i < _targets.length; i++) {
      uint16 flags = uint16(_data[i].length) | (_delegates[i] ? 0x4000 : 0);
      action = abi.encodePacked(action, _targets[i], flags, _data[i]);
    }
  }

  function _packedFixedDepositAction(uint256 _balance) internal view returns (bytes memory) {
    uint256 bridged = _balance - FEE - TIP;
    return abi.encodePacked(
      uint40(block.timestamp + 1 hours),
      sweeper,
      _packedCall(address(DAI), abi.encodeCall(IERC20.transfer, (feeJar, FEE))),
      _packedCall(address(DAI), abi.encodeCall(IERC20.transfer, (sweeper, TIP))),
      _packedCall(address(DAI), abi.encodeCall(IERC20.approve, (address(portal), bridged))),
      _packedCall(address(portal), abi.encodeCall(portal.deposit, (RECIPIENT, bridged)))
    );
  }

  function _packedCall(address _target, bytes memory _data) internal pure returns (bytes memory) {
    return abi.encodePacked(_target, uint16(_data.length), _data);
  }

  function _txGas() internal returns (uint256) {
    (, uint64 used,, int64 refunded,,) = _lastCallGas();
    uint256 refund = uint256(uint64(refunded));
    uint256 cap = uint256(used) / 5;
    return uint256(used) - (refund < cap ? refund : cap);
  }

  function _lastCallGas() internal returns (uint64, uint64, uint64, int64, uint64, uint64) {
    (bool ok, bytes memory data) = address(vm).call(abi.encodeWithSignature("lastCallGas()"));
    require(ok, "lastCallGas failed");
    return abi.decode(data, (uint64, uint64, uint64, int64, uint64, uint64));
  }
}
