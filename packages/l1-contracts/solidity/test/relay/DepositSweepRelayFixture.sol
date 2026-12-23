// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IERC20} from "@oz/token/ERC20/IERC20.sol";
import {NATIVE_ETH} from "@periphery/MainnetAddresses.sol";
import {RelayForkFixture} from "@test/relay/RelayForkFixture.sol";
import {RelaySpec} from "@test/relay/RelayHarness.sol";

/// Two sweeps of one deposit address: the first deploys the address, and a later one finds it deployed.
abstract contract DepositSweepRelayFixture is RelayForkFixture {
  address internal constant SUSDS = 0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD;
  address internal constant STEAKUSDC = 0xbeef088055857739C12CD3765F20b7679Def0f51;
  bool internal constant RESWEEPABLE = true;

  /// The token and the address a relayed sweep must empty.
  address internal sweptToken;
  address internal sweptAddress;

  /// The flow's name in the report, and the cap of its relay target.
  function _flow() internal pure virtual returns (string memory);
  function _cap() internal pure virtual returns (uint64);

  /// The deposit address of `_intent`.
  function _depositAddress(bytes memory _intent) internal view virtual returns (address);

  /// The relay that sweeps `_token` from the deposit address of `_intent`, which has code when `_hasCode`.
  function _sweep(address _token, bytes memory _intent, bool _hasCode) internal view virtual returns (RelaySpec memory);

  /// Leaves each fee recipient of a sweep without the fee token, which is when a sweep costs the most.
  function _emptyFeeRecipients(address _feeToken) internal virtual {
    deal(_feeToken, TABLE_BENEFICIARY, 0);
  }

  function _recovery() internal pure returns (bytes32) {
    return _recoveryCommitment("relay.deposit");
  }

  /// A relay holds once the address is empty: a Multicall3 batch whose deploy call runs out of gas sweeps an address
  /// without code, which succeeds and moves nothing.
  function _relayHeld() internal view override returns (bool) {
    return sweptAddress == address(0) || _balance(sweptToken, sweptAddress) == 0;
  }

  /// Sweeps `_token`, which settles as `_feeToken`, from an undeployed address and then from the same address again.
  function _sweepTwice(
    string memory _label,
    address _token,
    address _feeToken,
    uint256 _amount,
    uint64 _firstLimit,
    uint64 _laterLimit
  ) internal {
    bytes memory intent = abi.encode(RECIPIENT_COMMITMENT);
    sweptToken = _token;
    sweptAddress = _depositAddress(intent);

    _fund(_token, sweptAddress, _amount);
    _emptyFeeRecipients(_feeToken);
    _measureFlow(_flow(), _label, "first", _sweep(_token, intent, false), _firstLimit, _cap());
    assertGt(sweptAddress.code.length, 0, "the first sweep deploys the address");

    _fund(_token, sweptAddress, _amount);
    _emptyFeeRecipients(_feeToken);
    _measureFlow(_flow(), _label, "later", _sweep(_token, intent, true), _laterLimit, _cap());
  }

  function _fund(address _token, address _to, uint256 _amount) internal {
    if (_token == NATIVE_ETH) {
      vm.deal(_to, _amount);
    } else {
      deal(_token, _to, _amount);
    }
  }

  function _balance(address _token, address _of) internal view returns (uint256) {
    return _token == NATIVE_ETH ? _of.balance : IERC20(_token).balanceOf(_of);
  }
}
