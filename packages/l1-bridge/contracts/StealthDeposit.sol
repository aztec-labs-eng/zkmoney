// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

import {ITEEPortal} from "@oxide/interfaces/ITEEPortal.sol";


/**
 * @title StealthDeposit
 * @notice Deployed via CREATE2 at a deterministic address. Constructor auto-sweeps
 *         any ERC20 balance to the oxide TEEPortal, bridging it to Aztec L2.
 *
 *         Flow:
 *         1. Sender computes the CREATE2 address off-chain (no on-chain tx needed).
 *         2. Sender transfers ERC20 tokens to that address.
 *         3. Anyone (relayer) calls StealthDepositFactory.deploy() which deploys
 *            this contract. The constructor atomically sweeps the tokens.
 * @notice CREATE2-deployed contract that bridges its USDC balance to Aztec L2.
 *
 *         Multi-use design: the constructor sweeps once (nonce = 0), and
 *         `sweep()` can be called permissionlessly to re-bridge any subsequent
 *         balance. Signed recovery also consumes the same per-contract `nonce`
 *         to prevent signature replay. Every later sweep uses the next value,
 *         so each L1→L2 message remains globally unique by construction.
 *
 *         The CREATE2 address is determined by the constructor args
 *         `(recipientHash, recoveryAddress, token, portal)`. Per-resolution
 *         uniqueness flows entirely through `recipientHash` (which embeds the
 *         gateway's per-resolution `salt`) and `recoveryAddress` (per-resolution
 *         secp256k1 scalar mul of the user's base recovery key). No explicit
 *         resolution nonce is needed on-chain.
 *
 *         Recovery: any ERC20 *other* than the bridge token, plus ETH, can
 *         be recovered via two paths:
 *           - Direct call from `recoveryAddress` (msg.sender gated).
 *           - Signed call (`recoverWithSig`, EIP-712) that anyone may submit,
 *             gas-paid by the submitter, with user-chosen destination +
 *             partial amount. Use `address(0)` as the ETH asset sentinel.
 *             The bridge token is not recoverable through either path — it
 *             must go through `sweep()` → portal.
 */
contract StealthDeposit is EIP712 {
  using SafeERC20 for IERC20;
  using ECDSA for bytes32;

  // ── Constants
  // ──────────────────────────────────────────────────────────

  /// @notice EIP-712 type hash for the signed recovery message.
  bytes32 public constant RECOVER_TYPEHASH =
    keccak256("Recover(address asset,uint256 amount,address destination,uint64 nonce)");

  // ── Errors
  // ─────────────────────────────────────────────────────────────

  error OnlyRecoveryAddress();
  error TokenNotRecoverable();
  error NothingToSweep();
  error BadNonce();
  error BadSignature();
  error EthTransferFailed();

  // ── Events
  // ─────────────────────────────────────────────────────────────

  /// @notice Emitted on every successful portal sweep (constructor + sweep()).
  event Swept(uint64 indexed nonce, uint256 amount);

  // ── Immutables
  // ─────────────────────────────────────────────────────────

  /// @notice Address that can recover stuck tokens (direct path) and whose
  ///         signature authorises the signed-recovery path.
  address public immutable recoveryAddress;

  /// @notice The bridge token. Reserved for the `sweep()` egress path — it
  ///         cannot be recovered through either direct or signed recovery.
  address public immutable bridgeToken;

  /// @notice The recipient hash this contract sweeps to. Fixed at deploy.
  bytes32 public immutable recipientHash;

  /// @notice The portal that receives bridged funds.
  address public immutable portal;

  // ── State
  // ──────────────────────────────────────────────────────────────

  /// @notice Per-contract counter. 0 for the constructor sweep, then strictly
  ///         increments for each subsequent sweep() or signed recovery.
  uint64 public nonce;

  // ── Constructor
  // ────────────────────────────────────────────────────────

  /**
   * @notice Deploy and atomically sweep the initial balance to the portal.
   * @param _recipientHash The recipient hash for the L2 claim.
   * @param _recoveryAddress Stealth recovery address (per-deposit, derived).
   * @param _token The ERC20 token being bridged (becomes the immutable `bridgeToken`).
   * @param _portal The ObsidionTokenPortal to deposit through.
   */
  constructor(bytes32 _recipientHash, address _recoveryAddress, address _token, address _portal)
    EIP712("ObsidionStealthDeposit", "1")
  {
    recoveryAddress = _recoveryAddress;
    bridgeToken = _token;
    recipientHash = _recipientHash;
    portal = _portal;

    uint256 balance = IERC20(_token).balanceOf(address(this));

    if (balance > 0) {
      // nonce defaults to 0 for the constructor sweep.
      _bridgeBalance(balance, 0);
    }
  }

  // ── Re-sweep
  // ───────────────────────────────────────────────────────────

  /**
   * @notice Bridge any current bridge-token balance to the Aztec portal.
   *         Permissionless; anyone may call. Reverts on zero balance so the
   *         counter only advances on real work.
   */
  function sweep() external {
    uint256 balance = IERC20(bridgeToken).balanceOf(address(this));
    if (balance == 0) revert NothingToSweep();

    nonce++;

    _bridgeBalance(balance, nonce);
  }

  function _bridgeBalance(uint256 amount, uint64 sweepNonce) private {
    IERC20(bridgeToken).forceApprove(portal, amount);
    ITEEPortal(portal).deposit(recipientHash, amount, sweepNonce);
    emit Swept(sweepNonce, amount);
  }

  // ── Direct recovery (escape hatch)
  // ─────────────────────────────────────

  function recover(address asset, uint256 amount, address destination) external {
    if (asset == bridgeToken) revert TokenNotRecoverable();
    if (msg.sender != recoveryAddress) revert OnlyRecoveryAddress();
    _recover(asset, amount, destination);
  }

  // ── Signed recovery (meta-tx)
  // ──────────────────────────────────────────

  function recoverWithSig(address asset, uint256 amount, address destination, uint64 expectedNonce, bytes calldata sig)
    external
  {
    if (asset == bridgeToken) revert TokenNotRecoverable();
    _checkAndAdvanceNonce(expectedNonce);

    bytes32 digest = _recoverDigest(asset, amount, destination, expectedNonce);
    if (digest.recover(sig) != recoveryAddress) revert BadSignature();

    _recover(asset, amount, destination);
  }

  // ── View helpers (for client signing)
  // ──────────────────────────────────

  function recoverDigest(address asset, uint256 amount, address destination, uint64 expectedNonce)
    external
    view
    returns (bytes32)
  {
    return _recoverDigest(asset, amount, destination, expectedNonce);
  }

  // ── Internal
  // ───────────────────────────────────────────────────────────

  function _recover(address asset, uint256 amount, address destination) internal {
    if (asset == address(0)) {
      (bool ok,) = destination.call{value: amount}("");
      if (!ok) revert EthTransferFailed();
    } else {
      IERC20(asset).safeTransfer(destination, amount);
    }
  }

  function _recoverDigest(address asset, uint256 amount, address destination, uint64 expectedNonce)
    internal
    view
    returns (bytes32)
  {
    return _hashTypedDataV4(keccak256(abi.encode(RECOVER_TYPEHASH, asset, amount, destination, expectedNonce)));
  }

  function _checkAndAdvanceNonce(uint64 expectedNonce) internal {
    if (expectedNonce != nonce + 1) revert BadNonce();
    nonce++;
  }

  receive() external payable {}
}
