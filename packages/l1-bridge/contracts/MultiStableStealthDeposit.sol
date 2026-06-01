// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";

import {ITEEPortal} from "@oxide/interfaces/ITEEPortal.sol";
import {ICurvePool} from "./interfaces/ICurvePool.sol";

/**
 * @title MultiStableStealthDeposit
 * @notice Stealth deposit that accepts USDC, USDT, or BOLD and forwards
 *         everything to the Oxide TEEPortal as BOLD.
 *
 *         Deployed as an EIP-1167 minimal proxy (clone) of a single shared
 *         implementation. The clone is created at a deterministic CREATE2
 *         address by `MultiStableStealthDepositFactory` and then `initialize`d
 *         in the same transaction; `initialize` runs the swap-and-deposit flow
 *         exactly once (it carries the logic that previously lived in the
 *         constructor). Because a clone never runs the implementation's
 *         constructor, all per-deposit work must happen in `initialize`.
 *
 *         Per-network token, pool, and threshold values are baked in as
 *         compile-time constants. `initialize` takes only the recipient hash
 *         and refund address — every other parameter (route, indices,
 *         slippage, MIN amounts) is fixed at build time.
 *
 *         Routes:
 *         - USDC → BOLD: single hop via Curve BOLD/USDC pool.
 *         - USDT → BOLD: USDT → USDC via Curve 3pool, then USDC → BOLD.
 *         - BOLD:        passthrough, no swap.
 *
 *         BOLD has no minimum because there is no swap to amortize gas against
 *         — any positive balance is forwarded. USDC and USDT below
 *         MIN_STABLE_6DEC are skipped so dust deposits do not pay swap gas.
 *
 *         `initialize` sums everything (pre-existing BOLD + swap outputs) and
 *         issues a single `portal.deposit` at the end.
 */
contract MultiStableStealthDeposit is Initializable, EIP712 {
  using SafeERC20 for IERC20;

  /// @dev EIP-712 typehash for an ERC20 recovery authorization signed by `refundAddress`.
  bytes32 private constant RECOVER_TYPEHASH =
    keccak256("Recover(address token,uint256 amount,address recipient)");

  /// @dev EIP-712 typehash for an ETH recovery authorization signed by `refundAddress`.
  bytes32 private constant RECOVER_ETH_TYPEHASH = keccak256("RecoverETH(address recipient)");

  // ── Mainnet constants ──────────────────────────────────────────────────────

  address internal constant USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
  address internal constant USDT = 0xdAC17F958D2ee523a2206206994597C13D831ec7;
  address internal constant BOLD = 0x6440f144b7e50D6a8439336510312d2F54beB01D;

  /// @dev Curve StableSwap-NG pool, coins: (0) BOLD, (1) USDC.
  address internal constant CURVE_BOLD_USDC = 0xEFc6516323FbD28e80B85A497B65A86243a54B3E;
  int128 internal constant BOLD_IDX_IN_BOLD_USDC = 0;
  int128 internal constant USDC_IDX_IN_BOLD_USDC = 1;

  /// @dev Curve 3pool (DAI/USDC/USDT), coins: (0) DAI, (1) USDC, (2) USDT.
  address internal constant CURVE_3POOL = 0xbEbc44782C7dB0a1A60Cb6fe97d0b483032FF1C7;
  int128 internal constant USDC_IDX_IN_3POOL = 1;
  int128 internal constant USDT_IDX_IN_3POOL = 2;

  /// @dev Placeholder portal address. Replaced by `vm.etch` in fork tests and
  ///      will be set per-network via codegen before any real deployment.
  address internal constant PORTAL = 0x000000000000000000000000000000000000B01D;

  uint256 internal constant MIN_STABLE_6DEC = 5e6; // $5 — placeholder, tune per network
  uint256 internal constant SLIPPAGE_BPS = 50; // 0.5% per hop
  uint256 internal constant BPS_DENOM = 10_000;
  uint256 internal constant SIX_TO_EIGHTEEN = 1e12;

  // ── Storage ───────────────────────────────────────────────────────────────

  /// @dev No longer `immutable`: clones do not run the implementation's
  ///      constructor, so this is set per-clone in `initialize`.
  address public refundAddress;

  // ── Constructor / initializer ───────────────────────────────────────────────

  /// @dev Runs once, on the shared implementation only. Sets the EIP-712
  ///      name/version immutables (baked into the implementation bytecode and
  ///      read by every clone via delegatecall) and locks the implementation so
  ///      it can never itself be initialized.
  constructor() EIP712("MultiStableStealthDeposit", "1") {
    _disableInitializers();
  }

  /// @notice One-shot setup run on the clone by the factory, in the same tx as
  ///         the CREATE2 deployment. Carries the swap-and-deposit logic.
  function initialize(bytes32 _recipientHash, address _refundAddress) external initializer {
    refundAddress = _refundAddress;

    // USDC leg — swap pre-existing USDC to BOLD via the BOLD/USDC pool.
    uint256 usdcBal = IERC20(USDC).balanceOf(address(this));
    if (usdcBal >= MIN_STABLE_6DEC) {
      uint256 minBold = (usdcBal * SIX_TO_EIGHTEEN * (BPS_DENOM - SLIPPAGE_BPS)) / BPS_DENOM;
      IERC20(USDC).forceApprove(CURVE_BOLD_USDC, usdcBal);
      ICurvePool(CURVE_BOLD_USDC).exchange(USDC_IDX_IN_BOLD_USDC, BOLD_IDX_IN_BOLD_USDC, usdcBal, minBold);
    }

    // USDT leg — two-hop: USDT → USDC via 3pool, then USDC → BOLD.
    // If both USDC and USDT were sent, the USDC leg above has already drained
    // pre-existing USDC, so the post-3pool USDC balance is exactly what the
    // 3pool produced.
    uint256 usdtBal = IERC20(USDT).balanceOf(address(this));
    if (usdtBal >= MIN_STABLE_6DEC) {
      uint256 minUsdc = (usdtBal * (BPS_DENOM - SLIPPAGE_BPS)) / BPS_DENOM;
      IERC20(USDT).forceApprove(CURVE_3POOL, usdtBal);
      ICurvePool(CURVE_3POOL).exchange(USDT_IDX_IN_3POOL, USDC_IDX_IN_3POOL, usdtBal, minUsdc);

      uint256 newUsdc = IERC20(USDC).balanceOf(address(this));
      uint256 minBold = (newUsdc * SIX_TO_EIGHTEEN * (BPS_DENOM - SLIPPAGE_BPS)) / BPS_DENOM;
      IERC20(USDC).forceApprove(CURVE_BOLD_USDC, newUsdc);
      ICurvePool(CURVE_BOLD_USDC).exchange(USDC_IDX_IN_BOLD_USDC, BOLD_IDX_IN_BOLD_USDC, newUsdc, minBold);
    }

    // BOLD leg — forward everything (pre-existing + swap outputs) to the portal.
    uint256 boldBal = IERC20(BOLD).balanceOf(address(this));
    if (boldBal > 0) {
      IERC20(BOLD).forceApprove(PORTAL, boldBal);
      // `deposit(bytes32,uint256,bytes)` with empty predicateAuth — matches the
      // existing single-token StealthDeposit's portal call shape.
      ITEEPortal(PORTAL).deposit(_recipientHash, boldBal, "");
    }
  }

  // ── Recovery ──────────────────────────────────────────────────────────────

  /// @notice Recover stuck tokens (wrong token sent, sub-MIN dust, etc.).
  /// @dev Permit-style: anyone may submit, but the call must carry an EIP-712
  ///      signature from `refundAddress` authorizing this exact (token, amount,
  ///      recipient). Funds go to the signer-chosen `_recipient`, so the caller
  ///      cannot redirect them. No nonce/deadline — the domain separator binds
  ///      the signature to this contract + chain, and replay can only re-send to
  ///      an already-authorized recipient.
  function recover(address _token, uint256 _amount, address _recipient, bytes calldata _signature) external {
    bytes32 structHash = keccak256(abi.encode(RECOVER_TYPEHASH, _token, _amount, _recipient));
    address signer = ECDSA.recover(_hashTypedDataV4(structHash), _signature);
    require(signer == refundAddress, "invalid signature");
    IERC20(_token).safeTransfer(_recipient, _amount);
  }

  /// @notice Recover ETH forced in via selfdestruct or coinbase. Sweeps the full
  ///         balance to `_recipient`, gated by an EIP-712 signature from
  ///         `refundAddress` (see `recover`).
  function recoverETH(address _recipient, bytes calldata _signature) external {
    bytes32 structHash = keccak256(abi.encode(RECOVER_ETH_TYPEHASH, _recipient));
    address signer = ECDSA.recover(_hashTypedDataV4(structHash), _signature);
    require(signer == refundAddress, "invalid signature");
    (bool ok, ) = _recipient.call{value: address(this).balance}("");
    require(ok, "ETH transfer failed");
  }
}
