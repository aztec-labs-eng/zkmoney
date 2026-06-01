// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";

import {MultiStableStealthDeposit} from "../contracts/MultiStableStealthDeposit.sol";
import {MultiStableStealthDepositFactory} from "../contracts/MultiStableStealthDepositFactory.sol";

/// @notice Mock TEEPortal — installed at the contract's hardcoded `PORTAL`
///         constant via `vm.etch`. Records the recipientHash / amount /
///         predicateAuth so we can assert `initialize`'s final portal call.
contract MockPortal {
  bytes32 public lastRecipientHash;
  uint256 public lastAmount;
  bytes public lastPredicateAuth;
  uint256 public depositCount;

  function deposit(bytes32 recipientHash, uint256 amount, bytes calldata predicateAuth)
    external
    returns (bytes32 key, uint256 index)
  {
    IERC20(0x6440f144b7e50D6a8439336510312d2F54beB01D).transferFrom(msg.sender, address(this), amount);
    lastRecipientHash = recipientHash;
    lastAmount = amount;
    lastPredicateAuth = predicateAuth;
    depositCount++;
    key = keccak256(abi.encodePacked(recipientHash, amount, depositCount));
    index = depositCount;
  }
}

/// @notice Mainnet-fork tests for MultiStableStealthDeposit. Run with:
///         forge test --match-contract MultiStableStealthDepositForkTest --fork-url <RPC>
contract MultiStableStealthDepositForkTest is Test {
  // Must mirror the constants in MultiStableStealthDeposit.sol.
  address constant USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
  address constant USDT = 0xdAC17F958D2ee523a2206206994597C13D831ec7;
  address constant BOLD = 0x6440f144b7e50D6a8439336510312d2F54beB01D;
  address constant PORTAL = 0x000000000000000000000000000000000000B01D;
  uint256 constant MIN_STABLE_6DEC = 5e6;

  MultiStableStealthDepositFactory factory;
  MockPortal mockPortal;
  uint256 constant refundPk = 0xBEEF;
  address refundAddr = vm.addr(refundPk);

  function setUp() public {
    // Install the mock portal at the constant address baked into the contract.
    mockPortal = new MockPortal();
    vm.etch(PORTAL, address(mockPortal).code);
    // Label for clearer traces.
    vm.label(PORTAL, "MockPortal");
    vm.label(USDC, "USDC");
    vm.label(USDT, "USDT");
    vm.label(BOLD, "BOLD");
    vm.label(0xEFc6516323FbD28e80B85A497B65A86243a54B3E, "Curve.BOLD_USDC");
    vm.label(0xbEbc44782C7dB0a1A60Cb6fe97d0b483032FF1C7, "Curve.3pool");

    factory = new MultiStableStealthDepositFactory();
  }

  // Helper: predicted CREATE2 address for the (recipientHash, refundAddr) pair.
  function _addressFor(bytes32 recipientHash) internal view returns (address) {
    return factory.computeAddress(recipientHash, refundAddr);
  }

  // Helper: EIP-712 domain separator for a deployed deposit at `deposit`.
  function _domainSeparator(address deposit) internal view returns (bytes32) {
    return keccak256(
      abi.encode(
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
        keccak256(bytes("MultiStableStealthDeposit")),
        keccak256(bytes("1")),
        block.chainid,
        deposit
      )
    );
  }

  // Helper: sign a `recover(token, amount, recipient)` authorization with `pk`.
  function _signRecover(uint256 pk, address deposit, address token, uint256 amount, address recipient)
    internal
    view
    returns (bytes memory)
  {
    bytes32 structHash =
      keccak256(abi.encode(keccak256("Recover(address token,uint256 amount,address recipient)"), token, amount, recipient));
    bytes32 digest = keccak256(abi.encodePacked("\x19\x01", _domainSeparator(deposit), structHash));
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
    return abi.encodePacked(r, s, v);
  }

  // Helper: sign a `recoverETH(recipient)` authorization with `pk`.
  function _signRecoverETH(uint256 pk, address deposit, address recipient) internal view returns (bytes memory) {
    bytes32 structHash = keccak256(abi.encode(keccak256("RecoverETH(address recipient)"), recipient));
    bytes32 digest = keccak256(abi.encodePacked("\x19\x01", _domainSeparator(deposit), structHash));
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
    return abi.encodePacked(r, s, v);
  }

  // ── computeAddress matches actual deployment ──────────────────────────────

  function test_ComputeAddressMatchesDeployment() public {
    bytes32 recipientHash = bytes32(uint256(0x1234));
    address predicted = _addressFor(recipientHash);
    address actual = factory.deploy(recipientHash, refundAddr);
    assertEq(actual, predicted, "CREATE2 address mismatch");
  }

  // ── USDC-only deposit swaps to BOLD ───────────────────────────────────────

  function test_UsdcOnly_SwapsToBold() public {
    bytes32 recipientHash = bytes32(uint256(0x1001));
    address predicted = _addressFor(recipientHash);

    uint256 usdcAmount = 1_000e6; // $1,000 USDC
    deal(USDC, predicted, usdcAmount);

    factory.deploy(recipientHash, refundAddr);

    // Portal received BOLD within slippage tolerance.
    uint256 boldAtPortal = IERC20(BOLD).balanceOf(PORTAL);
    uint256 expectedFloor = (usdcAmount * 1e12 * 9950) / 10_000; // ≥ 99.5% of nominal
    assertGe(boldAtPortal, expectedFloor, "portal BOLD below slippage floor");
    assertEq(IERC20(USDC).balanceOf(predicted), 0, "deposit address should have zero USDC");

    // Portal call shape: empty predicateAuth.
    assertEq(MockPortal(PORTAL).lastRecipientHash(), recipientHash, "recipientHash mismatch");
    assertEq(MockPortal(PORTAL).lastAmount(), boldAtPortal, "lastAmount should equal BOLD swept");
    assertEq(MockPortal(PORTAL).lastPredicateAuth().length, 0, "predicateAuth should be empty");
  }

  // ── USDT-only deposit (two-hop USDT→USDC→BOLD) ───────────────────────────

  function test_UsdtOnly_TwoHopSwapsToBold() public {
    bytes32 recipientHash = bytes32(uint256(0x1002));
    address predicted = _addressFor(recipientHash);

    uint256 usdtAmount = 1_000e6;
    deal(USDT, predicted, usdtAmount);

    factory.deploy(recipientHash, refundAddr);

    uint256 boldAtPortal = IERC20(BOLD).balanceOf(PORTAL);
    // Two hops, two 50bps tolerances → conservative floor is 99% of nominal.
    uint256 expectedFloor = (usdtAmount * 1e12 * 9900) / 10_000;
    assertGe(boldAtPortal, expectedFloor, "portal BOLD below two-hop slippage floor");
    assertEq(IERC20(USDT).balanceOf(predicted), 0, "deposit address should have zero USDT");
    assertEq(IERC20(USDC).balanceOf(predicted), 0, "deposit address should have zero USDC after 2nd hop");
  }

  // ── BOLD-only deposit passes through with no swap ────────────────────────

  function test_BoldOnly_Passthrough() public {
    bytes32 recipientHash = bytes32(uint256(0x1003));
    address predicted = _addressFor(recipientHash);

    uint256 boldAmount = 250e18;
    deal(BOLD, predicted, boldAmount);

    factory.deploy(recipientHash, refundAddr);

    assertEq(IERC20(BOLD).balanceOf(PORTAL), boldAmount, "portal BOLD should equal exact deposit");
    assertEq(IERC20(BOLD).balanceOf(predicted), 0, "deposit address should have zero BOLD");
    assertEq(MockPortal(PORTAL).lastAmount(), boldAmount, "lastAmount should equal nominal");
  }

  // ── Tiny BOLD deposit still bridges (no minimum on BOLD) ─────────────────

  function test_TinyBold_StillBridges() public {
    bytes32 recipientHash = bytes32(uint256(0x1004));
    address predicted = _addressFor(recipientHash);

    deal(BOLD, predicted, 1); // 1 wei BOLD

    factory.deploy(recipientHash, refundAddr);

    assertEq(IERC20(BOLD).balanceOf(PORTAL), 1, "portal should receive even 1 wei BOLD");
    assertEq(MockPortal(PORTAL).depositCount(), 1, "depositCount should be 1");
  }

  // ── Mixed USDC + BOLD → single portal.deposit with summed BOLD ───────────

  function test_MixedUsdcAndBold_SinglePortalCallSummed() public {
    bytes32 recipientHash = bytes32(uint256(0x1005));
    address predicted = _addressFor(recipientHash);

    uint256 usdcAmount = 500e6;
    uint256 boldAmount = 100e18;
    deal(USDC, predicted, usdcAmount);
    deal(BOLD, predicted, boldAmount);

    factory.deploy(recipientHash, refundAddr);

    uint256 boldAtPortal = IERC20(BOLD).balanceOf(PORTAL);
    uint256 expectedFloor = (usdcAmount * 1e12 * 9950) / 10_000 + boldAmount;
    assertGe(boldAtPortal, expectedFloor, "portal BOLD below floor (USDC-swap + passthrough BOLD)");
    assertEq(MockPortal(PORTAL).depositCount(), 1, "exactly one portal.deposit call");
    assertEq(MockPortal(PORTAL).lastAmount(), boldAtPortal, "single deposit equals total BOLD");
  }

  // ── All three legs active ────────────────────────────────────────────────

  function test_AllThreeLegs_Active() public {
    bytes32 recipientHash = bytes32(uint256(0x1006));
    address predicted = _addressFor(recipientHash);

    uint256 usdcAmount = 300e6;
    uint256 usdtAmount = 200e6;
    uint256 boldAmount = 50e18;
    deal(USDC, predicted, usdcAmount);
    deal(USDT, predicted, usdtAmount);
    deal(BOLD, predicted, boldAmount);

    factory.deploy(recipientHash, refundAddr);

    uint256 boldAtPortal = IERC20(BOLD).balanceOf(PORTAL);
    uint256 expectedFloor = (usdcAmount * 1e12 * 9950) / 10_000 + (usdtAmount * 1e12 * 9900) / 10_000 + boldAmount;
    assertGe(boldAtPortal, expectedFloor, "all-three-legs portal BOLD below floor");
    assertEq(IERC20(USDC).balanceOf(predicted), 0, "no USDC left");
    assertEq(IERC20(USDT).balanceOf(predicted), 0, "no USDT left");
    assertEq(IERC20(BOLD).balanceOf(predicted), 0, "no BOLD left");
    assertEq(MockPortal(PORTAL).depositCount(), 1, "exactly one portal.deposit call");
  }

  // ── Below-MIN USDC dust does not swap (and BOLD == 0 → no portal call) ──

  function test_DustUsdc_NoOpDeploy() public {
    bytes32 recipientHash = bytes32(uint256(0x1007));
    address predicted = _addressFor(recipientHash);

    uint256 dust = MIN_STABLE_6DEC - 1; // $4.999_999
    deal(USDC, predicted, dust);

    address deployed = factory.deploy(recipientHash, refundAddr);

    assertEq(IERC20(USDC).balanceOf(deployed), dust, "USDC dust should remain");
    assertEq(MockPortal(PORTAL).depositCount(), 0, "no portal deposit should occur");

    // recover() returns the dust — submitted by an arbitrary relayer with the
    // refundAddress's signature.
    bytes memory sig = _signRecover(refundPk, deployed, USDC, dust, refundAddr);
    vm.prank(address(0xC0FFEE)); // arbitrary relayer, not the refundAddress
    MultiStableStealthDeposit(deployed).recover(USDC, dust, refundAddr, sig);
    assertEq(IERC20(USDC).balanceOf(refundAddr), dust, "refund should hold dust");
  }

  // ── Wrong token (DAI) → no-op deploy, recover() works ───────────────────

  function test_WrongToken_NoOp_Recoverable() public {
    address DAI = 0x6B175474E89094C44Da98b954EedeAC495271d0F;
    bytes32 recipientHash = bytes32(uint256(0x1008));
    address predicted = _addressFor(recipientHash);

    uint256 daiAmount = 1_000e18;
    deal(DAI, predicted, daiAmount);

    address deployed = factory.deploy(recipientHash, refundAddr);

    assertEq(IERC20(DAI).balanceOf(deployed), daiAmount, "DAI should remain");
    assertEq(MockPortal(PORTAL).depositCount(), 0, "no portal deposit");

    bytes memory sig = _signRecover(refundPk, deployed, DAI, daiAmount, refundAddr);
    vm.prank(address(0xC0FFEE)); // arbitrary relayer
    MultiStableStealthDeposit(deployed).recover(DAI, daiAmount, refundAddr, sig);
    assertEq(IERC20(DAI).balanceOf(refundAddr), daiAmount, "refund should recover DAI");
  }

  // ── Zero balance: deploy no-ops cleanly ─────────────────────────────────

  function test_ZeroBalance_NoOpDeploy() public {
    bytes32 recipientHash = bytes32(uint256(0x1009));

    factory.deploy(recipientHash, refundAddr);

    assertEq(MockPortal(PORTAL).depositCount(), 0, "no portal deposit on empty deploy");
  }

  // ── recover requires a signature from refundAddress (any caller) ─────────

  function test_RecoverRequiresRefundSignature() public {
    bytes32 recipientHash = bytes32(uint256(0x100A));
    address predicted = _addressFor(recipientHash);
    deal(USDC, predicted, 1); // dust below MIN

    address deployed = factory.deploy(recipientHash, refundAddr);

    // A signature from a non-refund key is rejected.
    uint256 badPk = 0xBAD;
    bytes memory badSig = _signRecover(badPk, deployed, USDC, 1, refundAddr);
    vm.prank(address(0xBAD));
    vm.expectRevert("invalid signature");
    MultiStableStealthDeposit(deployed).recover(USDC, 1, refundAddr, badSig);

    // A valid refundAddress signature succeeds even when an unrelated relayer
    // submits it.
    bytes memory sig = _signRecover(refundPk, deployed, USDC, 1, refundAddr);
    vm.prank(address(0xC0FFEE));
    MultiStableStealthDeposit(deployed).recover(USDC, 1, refundAddr, sig);
    assertEq(IERC20(USDC).balanceOf(refundAddr), 1);
  }

  // ── recover routes funds to the signer-chosen recipient ──────────────────

  function test_RecoverToArbitraryRecipient() public {
    bytes32 recipientHash = bytes32(uint256(0x100B));
    address predicted = _addressFor(recipientHash);
    deal(USDC, predicted, 1); // dust below MIN

    address deployed = factory.deploy(recipientHash, refundAddr);

    address recipient = address(0xCAFE);
    bytes memory sig = _signRecover(refundPk, deployed, USDC, 1, recipient);
    vm.prank(address(0xC0FFEE));
    MultiStableStealthDeposit(deployed).recover(USDC, 1, recipient, sig);

    assertEq(IERC20(USDC).balanceOf(recipient), 1, "funds follow the signature, not msg.sender");
    assertEq(IERC20(USDC).balanceOf(refundAddr), 0, "refundAddress should not receive funds");
  }

  // ── recoverETH sweeps ETH to the signer-chosen recipient ─────────────────

  function test_RecoverETH_Signed() public {
    bytes32 recipientHash = bytes32(uint256(0x100C));

    address deployed = factory.deploy(recipientHash, refundAddr);
    vm.deal(deployed, 1 ether);

    address recipient = address(0xCAFE);
    uint256 balBefore = recipient.balance;
    bytes memory sig = _signRecoverETH(refundPk, deployed, recipient);
    vm.prank(address(0xC0FFEE));
    MultiStableStealthDeposit(deployed).recoverETH(recipient, sig);

    assertEq(recipient.balance - balBefore, 1 ether, "recipient should receive swept ETH");
    assertEq(deployed.balance, 0, "deposit ETH balance should be drained");
  }

  // ── Clone pattern guards ─────────────────────────────────────────────────

  // A deployed clone cannot be re-initialized (the swap-and-deposit flow runs
  // exactly once).
  function test_CannotReinitializeClone() public {
    bytes32 recipientHash = bytes32(uint256(0x100D));
    address deployed = factory.deploy(recipientHash, refundAddr);

    vm.expectRevert(Initializable.InvalidInitialization.selector);
    MultiStableStealthDeposit(deployed).initialize(recipientHash, refundAddr);
  }

  // Deploying the same (recipientHash, refundAddr) pair twice reverts: the salt
  // is derived from the args, so the second CREATE2 collides with the first.
  function test_CannotRedeploySameParams() public {
    bytes32 recipientHash = bytes32(uint256(0x100E));
    factory.deploy(recipientHash, refundAddr);

    vm.expectRevert(); // ERC-1167 clone create fails at an occupied address
    factory.deploy(recipientHash, refundAddr);
  }

  // The shared implementation is locked at construction and can never itself be
  // initialized.
  function test_ImplementationCannotBeInitialized() public {
    address impl = factory.implementation();

    vm.expectRevert(Initializable.InvalidInitialization.selector);
    MultiStableStealthDeposit(impl).initialize(bytes32(uint256(0x1)), refundAddr);
  }
}
