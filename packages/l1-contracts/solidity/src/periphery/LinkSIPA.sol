// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IOxidePortal} from "@core/interfaces/IOxidePortal.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {RecoveryAuthLib} from "@periphery/RecoveryAuthLib.sol";

// solhint-disable-next-line oxide/no-comments
/**
 * @notice An address that pays whoever holds a link. The funder sends a token to the address before anyone knows who
 * will claim it. The address commits to a link key, and the holder of that key signs where the balance goes when they
 * claim: to an address, such as their registration SIPA, or to a portal as a deposit. A relayer runs the signed claim
 * and takes the tip that the claim names.
 *
 * At the expiry the link key loses the balance to the funder. From then on the funder signs a claim of the same
 * shape, so the balance can go back to an L1 address or to an L2 account. A funder that never signs still gets it:
 * anyone can send what the address holds to the funder's own address, after the expiry or after the one claim ran.
 */
contract LinkSIPA {
  using SafeERC20 for IERC20;

  enum Action {
    Transfer,
    PortalDeposit
  }

  struct Args {
    address linkKey;
    address funder;
    uint64 expiry;
  }

  // solhint-disable oxide/no-comments
  struct Claim {
    address token;
    Action action;
    // The recipient of a Transfer, or the portal of a PortalDeposit.
    address target;
    // The L2 recipient commitment of a PortalDeposit. Zero for a Transfer.
    bytes32 recipientCommitment;
    // Paid to the relayer that runs the claim, in `token`.
    uint256 relayerTip;
  }
  // solhint-enable oxide/no-comments

  error LinkSIPA__NotClone();
  error LinkSIPA__Expired(uint256 expiry);
  error LinkSIPA__NotExpired(uint256 expiry);
  error LinkSIPA__AlreadyClaimed();
  error LinkSIPA__InvalidSignature();
  error LinkSIPA__ZeroTarget();
  error LinkSIPA__CommitmentOnTransfer();
  error LinkSIPA__BalanceNotAboveTip(uint256 balance, uint256 relayerTip);
  error LinkSIPA__EmptyBalance();

  event Claimed(
    address indexed token,
    Action action,
    address indexed target,
    bytes32 recipientCommitment,
    uint256 amount,
    uint256 relayerTip
  );
  event Sweep(uint256 index, uint256 amount);
  event Refunded(address indexed token, address indexed funder, uint256 amount);

  address private immutable IMPLEMENTATION = address(this);

  bool public claimed;

  function linkKey() external view returns (address) {
    return _args().linkKey;
  }

  function funder() external view returns (address) {
    return _args().funder;
  }

  function expiry() external view returns (uint64) {
    return _args().expiry;
  }

  function claimDigest(Claim calldata _claim) public view returns (bytes32) {
    return keccak256(abi.encode(address(this), block.chainid, _claim));
  }

  function claim(Claim calldata _claim, bytes calldata _signature, address _tipRecipient) external {
    Args memory args = _args();
    require(block.timestamp < args.expiry, LinkSIPA__Expired(args.expiry));
    _run(args.linkKey, _claim, _signature, _tipRecipient);
  }

  function reclaim(Claim calldata _claim, bytes calldata _signature, address _tipRecipient) external {
    Args memory args = _args();
    require(block.timestamp >= args.expiry, LinkSIPA__NotExpired(args.expiry));
    _run(args.funder, _claim, _signature, _tipRecipient);
  }

  function _run(address _signer, Claim calldata _claim, bytes calldata _signature, address _tipRecipient) private {
    require(!claimed, LinkSIPA__AlreadyClaimed());
    require(_claim.target != address(0), LinkSIPA__ZeroTarget());
    require(RecoveryAuthLib.isValidSignature(_signer, claimDigest(_claim), _signature), LinkSIPA__InvalidSignature());

    claimed = true;

    IERC20 token = IERC20(_claim.token);
    uint256 balance = token.balanceOf(address(this));
    require(balance > _claim.relayerTip, LinkSIPA__BalanceNotAboveTip(balance, _claim.relayerTip));
    uint256 amount = balance - _claim.relayerTip;

    if (_claim.relayerTip > 0) {
      token.safeTransfer(_tipRecipient, _claim.relayerTip);
    }
    if (_claim.action == Action.PortalDeposit) {
      token.forceApprove(_claim.target, amount);
      (, uint256 index, uint256 creditedAmount) =
        IOxidePortal(_claim.target).deposit(_claim.recipientCommitment, amount);
      emit Sweep(index, creditedAmount);
    } else {
      require(_claim.recipientCommitment == bytes32(0), LinkSIPA__CommitmentOnTransfer());
      token.safeTransfer(_claim.target, amount);
    }

    emit Claimed(_claim.token, _claim.action, _claim.target, _claim.recipientCommitment, amount, _claim.relayerTip);
  }

  function refund(address _token) external {
    Args memory args = _args();
    require(claimed || block.timestamp >= args.expiry, LinkSIPA__NotExpired(args.expiry));
    uint256 balance = IERC20(_token).balanceOf(address(this));
    require(balance > 0, LinkSIPA__EmptyBalance());
    IERC20(_token).safeTransfer(args.funder, balance);
    emit Refunded(_token, args.funder, balance);
  }

  function _args() private view returns (Args memory) {
    require(address(this) != IMPLEMENTATION, LinkSIPA__NotClone());
    return abi.decode(Clones.fetchCloneArgs(address(this)), (Args));
  }
}
