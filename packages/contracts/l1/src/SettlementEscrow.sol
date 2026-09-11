// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IUniversalRouter} from "@uniswap/universal-router/contracts/interfaces/IUniversalRouter.sol";
import {Commands} from "@uniswap/universal-router/contracts/libraries/Commands.sol";
import {ActionConstants} from "@uniswap/v4-periphery/src/libraries/ActionConstants.sol";

/// @notice Settles one invoice. Funded with the payer's input token at a counterfactual address, it buys exactly
///         `Terms.exactOutput` of `Terms.outputToken` for `Terms.payee` and returns every unspent input unit to
///         `Terms.refundTo`. The swap is exact-OUTPUT: an invoice for 312.40 settled at 281.10 is an unpaid invoice
///         with a balance, so the invoiced total is fixed and the price moves on the input side, under `maxInput`.
///
///         Each escrow is an ERC-1167 clone of a single implementation with `Terms` embedded in the clone's bytecode
///         as immutable args (deployed by `SettlementEscrowFactory`), so the CREATE2 address commits to the payee,
///         the output token, the exact output, the maximum input, the refund address, the deadline and the tip.
///         Money at that address has exactly two ways out, both fixed before it arrives: to the payee on those terms,
///         or back to the payer. A sweep cannot be redirected and the caller chooses nothing.
///
///         The route is not in `Terms` — it does not need to be. The router enforces `exactOutput` and `maxInput`, so
///         the payer's worst case is bounded whatever path is taken. Pinning it anyway removes the last discretion:
///         the path is fixed by the implementation, and the implementation is in the address preimage.
///
///         Nothing here knows whether the invoiced figure was parsed or proven. The evidence tier is a hashed field
///         of `commitment`, decided before an escrow exists; the L1 leg settles what it is told to settle.
contract SettlementEscrow {
  using SafeERC20 for IERC20;

  /// @notice The per-escrow settlement terms baked into each clone's bytecode.
  /// @dev `commitment` is the invoice's `PaymentCommitment.commitment`. It is salted, so publishing it on L1
  ///      discloses neither the payee domain nor the amount, and it is unique per invoice, so it doubles as the
  ///      nonce that holds two identically-priced invoices at different addresses.
  struct Terms {
    address payee;
    address outputToken;
    uint256 exactOutput;
    uint256 maxInput;
    address refundTo;
    uint64 deadline;
    uint256 relayerTip;
    bytes32 commitment;
  }

  error SettlementEscrow__NotClone();
  error SettlementEscrow__NotFactory();
  error SettlementEscrow__AlreadySettled();
  error SettlementEscrow__QuoteExpired(uint64 deadline);
  error SettlementEscrow__Underfunded(uint256 balance, uint256 required);
  error SettlementEscrow__RefundNotOpen(uint64 deadline);
  error SettlementEscrow__UnsupportedOutput(address outputToken);
  error SettlementEscrow__NotRescuable();

  /// @dev DAI/USDC 0.01%, the pool oxide's own routes pin for this pair.
  uint24 internal constant INPUT_USDC_POOL_FEE = 100;

  /// @dev Clones run this code via delegatecall, so `address(this)` only equals this on the bare implementation.
  address private immutable IMPLEMENTATION = address(this);
  address public immutable FACTORY;

  // Constructor params rather than hardcoded constants so an anvil e2e can pass mocks; the mainnet deploy passes
  // the canonical addresses.
  IERC20 public immutable INPUT_TOKEN;
  address public immutable USDC;
  IUniversalRouter public immutable UNISWAP_UNIVERSAL_ROUTER;

  /// @dev Exact output means a second run would pay the invoice a second time. Settlement happens once.
  bool public settled;

  constructor(IERC20 _inputToken, address _usdc, IUniversalRouter _router) {
    FACTORY = msg.sender;
    INPUT_TOKEN = _inputToken;
    USDC = _usdc;
    UNISWAP_UNIVERSAL_ROUTER = _router;
  }

  function terms() external view returns (Terms memory) {
    return _terms();
  }

  /// @notice Buy the payee their exact output, tip `_caller`, return the rest to the payer. Factory-only: the
  ///         factory passes its own caller, and reverts rather than half-paying.
  function settle(address _caller) external {
    require(msg.sender == FACTORY, SettlementEscrow__NotFactory());
    Terms memory t = _terms();
    require(!settled, SettlementEscrow__AlreadySettled());
    require(block.timestamp <= t.deadline, SettlementEscrow__QuoteExpired(t.deadline));

    uint256 required = t.maxInput + t.relayerTip;
    uint256 balance = INPUT_TOKEN.balanceOf(address(this));
    require(balance >= required, SettlementEscrow__Underfunded(balance, required));

    // Set before the swap: the output token's transfer to the payee is an external call.
    settled = true;

    _swapExactOutput(t);
    if (t.relayerTip > 0) INPUT_TOKEN.safeTransfer(_caller, t.relayerTip);
    _returnInput(t.refundTo);
  }

  /// @notice Send the input balance back to the payer, less a tip to `_caller`. Open once the deadline has passed or
  ///         the invoice is settled; the payer may call it whenever they like, since it is their money and the payee
  ///         has no claim on it until the swap runs. Idempotent, so input arriving late is never stuck.
  function refund(address _caller) external {
    require(msg.sender == FACTORY, SettlementEscrow__NotFactory());
    Terms memory t = _terms();
    bool open = settled || block.timestamp > t.deadline || _caller == t.refundTo;
    require(open, SettlementEscrow__RefundNotOpen(t.deadline));

    uint256 balance = INPUT_TOKEN.balanceOf(address(this));
    if (balance == 0) return;

    // Capped at the balance so a dust-funded escrow still empties. The payer tips no one to move their own money.
    uint256 tip = t.relayerTip < balance ? t.relayerTip : balance;
    if (_caller == t.refundTo) tip = 0;
    if (tip > 0) INPUT_TOKEN.safeTransfer(_caller, tip);
    _returnInput(t.refundTo);
  }

  /// @notice Send a token the escrow was never meant to hold to the payer. The output token is paid straight to the
  ///         payee and never rests here, so anything but `INPUT_TOKEN` arriving is a misdirected transfer with no
  ///         other way out. Factory-only for one entry point, though the destination is fixed either way.
  function rescue(IERC20 _token) external {
    require(msg.sender == FACTORY, SettlementEscrow__NotFactory());
    require(_token != INPUT_TOKEN, SettlementEscrow__NotRescuable());

    uint256 balance = _token.balanceOf(address(this));
    if (balance > 0) _token.safeTransfer(_terms().refundTo, balance);
  }

  /// @dev `V3_SWAP_EXACT_OUT` reverts on `amountIn > maxInput` (`V3TooMuchRequested`) and on any output but
  ///      `exactOutput` (`V3InvalidAmountOut`), so both bounds are the router's to enforce. `payerIsUser = false`
  ///      makes the router spend the balance transferred to it; `SWEEP` hands what it did not spend back here.
  function _swapExactOutput(Terms memory _t) private {
    INPUT_TOKEN.safeTransfer(address(UNISWAP_UNIVERSAL_ROUTER), _t.maxInput);

    bytes memory commands = abi.encodePacked(uint8(Commands.V3_SWAP_EXACT_OUT), uint8(Commands.SWEEP));
    bytes[] memory inputs = new bytes[](2);
    inputs[0] =
      abi.encode(
        _t.payee,
        _t.exactOutput,
        _t.maxInput,
        _exactOutputPath(_t.outputToken),
        /* payerIsUser */
        false
      );
    inputs[1] = abi.encode(
      address(INPUT_TOKEN),
      ActionConstants.MSG_SENDER,
      /* amountMinimum */
      uint256(0)
    );

    UNISWAP_UNIVERSAL_ROUTER.execute(commands, inputs, _t.deadline);
  }

  /// @dev v3 exact-output paths run output token first.
  function _exactOutputPath(address _outputToken) private view returns (bytes memory) {
    require(_outputToken == USDC, SettlementEscrow__UnsupportedOutput(_outputToken));
    return abi.encodePacked(USDC, INPUT_USDC_POOL_FEE, address(INPUT_TOKEN));
  }

  function _returnInput(address _refundTo) private {
    uint256 residue = INPUT_TOKEN.balanceOf(address(this));
    if (residue > 0) INPUT_TOKEN.safeTransfer(_refundTo, residue);
  }

  /// @dev Decode the clone's immutable args from its own bytecode. The bare implementation has none (and never holds
  ///      funds), so it reverts.
  function _terms() private view returns (Terms memory) {
    require(address(this) != IMPLEMENTATION, SettlementEscrow__NotClone());
    return abi.decode(Clones.fetchCloneArgs(address(this)), (Terms));
  }
}
