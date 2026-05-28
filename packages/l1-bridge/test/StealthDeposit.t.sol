// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Test} from "forge-std/Test.sol";
import {StealthDeposit} from "../contracts/StealthDeposit.sol";
import {StealthDepositFactory} from "../contracts/StealthDepositFactory.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

// Minimal mock ERC20 for testing
contract MockERC20 is IERC20 {
  string public name = "Mock Token";
  string public symbol = "MOCK";
  uint8 public decimals = 6;
  uint256 public totalSupply;
  mapping(address => uint256) public balanceOf;
  mapping(address => mapping(address => uint256)) public allowance;

  function mint(address to, uint256 amount) external {
    balanceOf[to] += amount;
    totalSupply += amount;
  }

  function transfer(address to, uint256 amount) external returns (bool) {
    balanceOf[msg.sender] -= amount;
    balanceOf[to] += amount;
    emit Transfer(msg.sender, to, amount);
    return true;
  }

  function approve(address spender, uint256 amount) external returns (bool) {
    allowance[msg.sender][spender] = amount;
    emit Approval(msg.sender, spender, amount);
    return true;
  }

  function transferFrom(address from, address to, uint256 amount) external returns (bool) {
    allowance[from][msg.sender] -= amount;
    balanceOf[from] -= amount;
    balanceOf[to] += amount;
    emit Transfer(from, to, amount);
    return true;
  }
}

// Minimal mock portal that records deposits. Matches oxide
// `deposit(bytes32,uint256,bytes)` and records the trailing predicateAuth
// blob so we can assert StealthDeposit passes the empty bytes value.
contract MockPortal {
    IERC20 public underlying;
    bytes32 public lastRecipientHash;
    uint256 public lastAmount;
    bytes public lastPredicateAuth;
    uint256 public depositCount;

  constructor(address _token) {
    underlying = IERC20(_token);
  }

    function deposit(bytes32 recipientHash, uint256 amount, bytes calldata predicateAuth)
        external
        returns (bytes32 key, uint256 index)
    {
        underlying.transferFrom(msg.sender, address(this), amount);
        lastRecipientHash = recipientHash;
        lastAmount = amount;
        lastPredicateAuth = predicateAuth;
        depositCount++;
        key = keccak256(abi.encodePacked(recipientHash, amount, depositCount));
        index = depositCount;
    }
}

contract StealthDepositTest is Test {
  StealthDepositFactory public factory;
  MockERC20 public token;
  MockERC20 public otherToken;
  MockPortal public portal;
  address public recoveryAddr;

  // Signer for signed-recovery tests. Pre-fund with ETH so it can submit
  // direct-path tests too, even though signed-path submitters don't need
  // funds.
  uint256 internal recoveryPk = 0xA11CE;

  function setUp() public {
    factory = new StealthDepositFactory();
    token = new MockERC20();
    otherToken = new MockERC20();
    portal = new MockPortal(address(token));
    recoveryAddr = vm.addr(recoveryPk);
  }

  // ── Helpers
  // ───────────────────────────────────────────────────────────

  function _deploy(bytes32 recipientHash) internal returns (address) {
    bytes32 salt = factory.computeSalt(recipientHash, recoveryAddr, address(token));
    return factory.deploy(salt, recipientHash, recoveryAddr, address(token), address(portal));
  }

  // ── computeAddress matches actual deployment
  // ──────────────────────────

  function test_ComputeAddressMatchesDeployment() public {
    bytes32 recipientHash = bytes32(uint256(0x1234));
    bytes32 salt = factory.computeSalt(recipientHash, recoveryAddr, address(token));
    address predicted = factory.computeAddress(salt, recipientHash, recoveryAddr, address(token), address(portal));

    token.mint(predicted, 1000e6);

    address actual = factory.deploy(salt, recipientHash, recoveryAddr, address(token), address(portal));
    assertEq(actual, predicted, "CREATE2 address mismatch");
  }

  // ── Constructor sweep
  // ──────────────────────────────────────────────────

  function test_ConstructorSweepsTokensWithSweepNonceZero() public {
    bytes32 recipientHash = bytes32(uint256(0xABCD));
    bytes32 salt = factory.computeSalt(recipientHash, recoveryAddr, address(token));
    address predicted = factory.computeAddress(salt, recipientHash, recoveryAddr, address(token), address(portal));

    uint256 amount = 500e6;
    token.mint(predicted, amount);

    vm.expectEmit(true, false, false, true);
    emit StealthDeposit.Swept(0, amount);

    factory.deploy(salt, recipientHash, recoveryAddr, address(token), address(portal));

        // Tokens should have been swept to the portal
        assertEq(token.balanceOf(address(portal)), amount, "portal should have received tokens");
        assertEq(token.balanceOf(predicted), 0, "deposit address should have zero balance");
        assertEq(portal.lastRecipientHash(), recipientHash, "portal should have correct recipientHash");
        assertEq(portal.lastAmount(), amount, "portal should have correct amount");
    }

    // ── StealthDeposit calls oxide-shape deposit() with empty predicateAuth ──

    function test_ConstructorCallsDepositWithEmptyPredicateAuth() public {
        bytes32 recipientHash = bytes32(uint256(0xCAFE));
        bytes32 salt = factory.computeSalt(recipientHash, refundAddr, address(token));
        address predicted = factory.computeAddress(
            salt, recipientHash, refundAddr, address(token), address(portal)
        );

        uint256 amount = 100e6;
        token.mint(predicted, amount);

        factory.deploy(salt, recipientHash, refundAddr, address(token), address(portal));

        // StealthDeposit must invoke `deposit(bytes32,uint256,bytes)` and pass
        // empty bytes for `_predicateAuth` (no predicate gating yet — IPredicate seam).
        assertEq(portal.lastPredicateAuth().length, 0, "predicateAuth should be empty bytes");
    }

    // ── Zero-balance deploy is no-op ──────────────────────────────────────────

  function test_ZeroBalanceDeployIsNoOp() public {
    bytes32 recipientHash = bytes32(uint256(0xDEAD));
    factory.deploy(
      factory.computeSalt(recipientHash, recoveryAddr, address(token)),
      recipientHash,
      recoveryAddr,
      address(token),
      address(portal)
    );
    assertEq(portal.depositCount(), 0);
  }

  // ── sweep() re-sweep
  // ──────────────────────────────────────────────────

  function test_SweepBumpsSweepNonceAndCallsPortal() public {
    bytes32 recipientHash = bytes32(uint256(0x1111));
    address deployed = _deploy(recipientHash);

    // After constructor (no balance), nonce = 0, portal.depositCount = 0
    assertEq(StealthDeposit(payable(deployed)).nonce(), 0);
    assertEq(portal.depositCount(), 0);

    // Fund the deployed contract and call sweep()
    token.mint(deployed, 200e6);
    vm.expectEmit(true, false, false, true);
    emit StealthDeposit.Swept(1, 200e6);
    StealthDeposit(payable(deployed)).sweep();

    assertEq(StealthDeposit(payable(deployed)).nonce(), 1);
    assertEq(portal.depositCount(), 1);
    assertEq(portal.lastNonce(), 1, "sweep() uses nonce 1");
    assertEq(portal.lastRecipientHash(), recipientHash);
    assertEq(portal.lastAmount(), 200e6);
    assertEq(token.balanceOf(deployed), 0);
  }

  function test_TwoSequentialSweepsIncrementNonce() public {
    bytes32 recipientHash = bytes32(uint256(0x2222));
    address deployed = _deploy(recipientHash);

    token.mint(deployed, 100e6);
    StealthDeposit(payable(deployed)).sweep();
    assertEq(portal.lastNonce(), 1);

    token.mint(deployed, 50e6);
    StealthDeposit(payable(deployed)).sweep();
    assertEq(StealthDeposit(payable(deployed)).nonce(), 2);
    assertEq(portal.lastNonce(), 2);
    assertEq(portal.depositCount(), 2);
  }

  function test_SweepWithZeroBalanceReverts() public {
    bytes32 recipientHash = bytes32(uint256(0x3333));
    address deployed = _deploy(recipientHash);

    // Balance is 0 because we didn't fund the predicted address before deploy.
    vm.expectRevert(StealthDeposit.NothingToSweep.selector);
    StealthDeposit(payable(deployed)).sweep();

    // nonce did not advance.
    assertEq(StealthDeposit(payable(deployed)).nonce(), 0);
  }

  function test_SweepIsPermissionless() public {
    bytes32 recipientHash = bytes32(uint256(0x4444));
    address deployed = _deploy(recipientHash);
    token.mint(deployed, 50e6);

    // Random address calls sweep() — succeeds.
    vm.prank(address(0xCAFE));
    StealthDeposit(payable(deployed)).sweep();

    assertEq(portal.depositCount(), 1);
  }

  // ── Direct recovery: parity check on bridge token
  // ─────────────────────

  function test_DirectRecoverRejectsBridgeToken() public {
    bytes32 recipientHash = bytes32(uint256(0x9999));
    address deployed = _deploy(recipientHash);

    token.mint(deployed, 100e6);

    // Even the recovery address cannot use direct recover() on the bridge token.
    vm.prank(recoveryAddr);
    vm.expectRevert(StealthDeposit.TokenNotRecoverable.selector);
    StealthDeposit(payable(deployed)).recover(address(token), 100e6, recoveryAddr);
  }

  function test_DirectRecoverOtherTokenToExplicitDestinationSucceeds() public {
    bytes32 recipientHash = bytes32(uint256(0xA1A1));
    address deployed = _deploy(recipientHash);
    address destination = address(0xD157);

    // Send a non-bridge ERC20 by mistake.
    otherToken.mint(deployed, 75e6);

    // Non-recovery address fails.
    vm.prank(address(0xBAD));
    vm.expectRevert(StealthDeposit.OnlyRecoveryAddress.selector);
    StealthDeposit(payable(deployed)).recover(address(otherToken), 75e6, destination);

    // Recovery address succeeds, and nonce stays at 0 (direct path is orthogonal).
    vm.prank(recoveryAddr);
    StealthDeposit(payable(deployed)).recover(address(otherToken), 75e6, destination);
    assertEq(otherToken.balanceOf(destination), 75e6);
    assertEq(StealthDeposit(payable(deployed)).nonce(), 0);
  }

  function test_DirectRecoverETHToExplicitDestinationSucceeds() public {
    bytes32 recipientHash = bytes32(uint256(0xAAAA));
    address deployed = _deploy(recipientHash);
    address destination = address(0xD158);

    vm.deal(deployed, 1 ether);

    vm.prank(address(0xBAD));
    vm.expectRevert(StealthDeposit.OnlyRecoveryAddress.selector);
    StealthDeposit(payable(deployed)).recover(address(0), 1 ether, destination);

    vm.prank(recoveryAddr);
    StealthDeposit(payable(deployed)).recover(address(0), 1 ether, destination);

    assertEq(destination.balance, 1 ether);
    assertEq(deployed.balance, 0);
    assertEq(StealthDeposit(payable(deployed)).nonce(), 0);
  }

  // ── Signed recovery
  // ───────────────────────────────────────────────────

  function _signRecover(
    address deposit,
    address asset,
    uint256 amount,
    address destination,
    uint64 expectedNonce,
    uint256 pk
  ) internal view returns (bytes memory) {
    bytes32 digest = StealthDeposit(payable(deposit)).recoverDigest(asset, amount, destination, expectedNonce);
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
    return abi.encodePacked(r, s, v);
  }

  function test_RecoverWithSigERC20HappyPath() public {
    bytes32 recipientHash = bytes32(uint256(0xB0B0));
    address deployed = _deploy(recipientHash);
    otherToken.mint(deployed, 100e6);

    address destination = address(0xD157);
    bytes memory sig = _signRecover(deployed, address(otherToken), 100e6, destination, 1, recoveryPk);

    // Submitted by an arbitrary address — proves it's anyone-callable.
    vm.prank(address(0xF00D));
    StealthDeposit(payable(deployed)).recoverWithSig(address(otherToken), 100e6, destination, 1, sig);

    assertEq(otherToken.balanceOf(destination), 100e6);
    assertEq(StealthDeposit(payable(deployed)).nonce(), 1);
  }

  function test_RecoverWithSigAdvancesNextSweepNonce() public {
    bytes32 recipientHash = bytes32(uint256(0xB0B1));
    address deployed = _deploy(recipientHash);
    otherToken.mint(deployed, 100e6);

    address destination = address(0xD157);
    bytes memory sig = _signRecover(deployed, address(otherToken), 100e6, destination, 1, recoveryPk);
    StealthDeposit(payable(deployed)).recoverWithSig(address(otherToken), 100e6, destination, 1, sig);

    token.mint(deployed, 25e6);
    StealthDeposit(payable(deployed)).sweep();

    assertEq(StealthDeposit(payable(deployed)).nonce(), 2);
    assertEq(portal.lastNonce(), 2, "sweep after signed recovery uses next shared nonce");
    assertEq(portal.lastAmount(), 25e6);
  }

  function test_RecoverWithSigPartialThenRemainder() public {
    bytes32 recipientHash = bytes32(uint256(0xB1B1));
    address deployed = _deploy(recipientHash);
    otherToken.mint(deployed, 200e6);

    address dest1 = address(0xAAA1);
    address dest2 = address(0xAAA2);

    // First half to dest1, nonce 1.
    bytes memory sig1 = _signRecover(deployed, address(otherToken), 100e6, dest1, 1, recoveryPk);
    StealthDeposit(payable(deployed)).recoverWithSig(address(otherToken), 100e6, dest1, 1, sig1);

    // Second half to dest2, nonce 2.
    bytes memory sig2 = _signRecover(deployed, address(otherToken), 100e6, dest2, 2, recoveryPk);
    StealthDeposit(payable(deployed)).recoverWithSig(address(otherToken), 100e6, dest2, 2, sig2);

    assertEq(otherToken.balanceOf(dest1), 100e6);
    assertEq(otherToken.balanceOf(dest2), 100e6);
    assertEq(StealthDeposit(payable(deployed)).nonce(), 2);
  }

  function test_RecoverWithSigRejectsBridgeToken() public {
    bytes32 recipientHash = bytes32(uint256(0xB2B2));
    address deployed = _deploy(recipientHash);
    token.mint(deployed, 100e6);

    // Sign over the bridge token — contract should reject before sig check.
    bytes memory sig = _signRecover(deployed, address(token), 100e6, address(0xD157), 1, recoveryPk);
    vm.expectRevert(StealthDeposit.TokenNotRecoverable.selector);
    StealthDeposit(payable(deployed)).recoverWithSig(address(token), 100e6, address(0xD157), 1, sig);

    // Nonce did not advance.
    assertEq(StealthDeposit(payable(deployed)).nonce(), 0);
  }

  function test_RecoverWithSigRejectsWrongSigner() public {
    bytes32 recipientHash = bytes32(uint256(0xB3B3));
    address deployed = _deploy(recipientHash);
    otherToken.mint(deployed, 50e6);

    uint256 wrongPk = 0xB0B;
    bytes memory badSig = _signRecover(deployed, address(otherToken), 50e6, address(0xD157), 1, wrongPk);

    vm.expectRevert(StealthDeposit.BadSignature.selector);
    StealthDeposit(payable(deployed)).recoverWithSig(address(otherToken), 50e6, address(0xD157), 1, badSig);

    // Nonce did not advance.
    assertEq(StealthDeposit(payable(deployed)).nonce(), 0);
  }

  function test_RecoverWithSigRejectsStaleNonce() public {
    bytes32 recipientHash = bytes32(uint256(0xB4B4));
    address deployed = _deploy(recipientHash);
    otherToken.mint(deployed, 100e6);

    // Land one valid recovery (advances nonce to 1).
    bytes memory sig1 = _signRecover(deployed, address(otherToken), 50e6, address(0xD157), 1, recoveryPk);
    StealthDeposit(payable(deployed)).recoverWithSig(address(otherToken), 50e6, address(0xD157), 1, sig1);

    // Replay the same nonce-1 signature — must revert.
    vm.expectRevert(StealthDeposit.BadNonce.selector);
    StealthDeposit(payable(deployed)).recoverWithSig(address(otherToken), 50e6, address(0xD157), 1, sig1);
  }

  function test_RecoverWithSigRejectsSkipAheadNonce() public {
    bytes32 recipientHash = bytes32(uint256(0xB5B5));
    address deployed = _deploy(recipientHash);
    otherToken.mint(deployed, 100e6);

    // current nonce = 0, expected = 1; sign for 5 instead.
    bytes memory sig = _signRecover(deployed, address(otherToken), 50e6, address(0xD157), 5, recoveryPk);
    vm.expectRevert(StealthDeposit.BadNonce.selector);
    StealthDeposit(payable(deployed)).recoverWithSig(address(otherToken), 50e6, address(0xD157), 5, sig);
  }

  function test_RecoverWithSigETHHappyPath() public {
    bytes32 recipientHash = bytes32(uint256(0xC0C0));
    address deployed = _deploy(recipientHash);

    // Force ETH into the contract via a self-destructing helper.
    vm.deal(address(this), 1 ether);
    ForceETH forcer = new ForceETH{value: 1 ether}(payable(deployed));
    assembly {
      pop(forcer)
    }
    assertEq(deployed.balance, 1 ether);

    address destination = address(0xD158);
    bytes memory sig = _signRecover(deployed, address(0), 1 ether, destination, 1, recoveryPk);

    // Submitted by an arbitrary address.
    vm.prank(address(0xF00D));
    StealthDeposit(payable(deployed)).recoverWithSig(address(0), 1 ether, destination, 1, sig);

    assertEq(destination.balance, 1 ether);
    assertEq(deployed.balance, 0);
    assertEq(StealthDeposit(payable(deployed)).nonce(), 1);
  }

  function test_RecoverWithSigETHRejectsWrongSigner() public {
    bytes32 recipientHash = bytes32(uint256(0xC1C1));
    address deployed = _deploy(recipientHash);
    vm.deal(deployed, 1 ether);

    bytes memory badSig = _signRecover(deployed, address(0), 1 ether, address(0xD158), 1, 0xB0B);
    vm.expectRevert(StealthDeposit.BadSignature.selector);
    StealthDeposit(payable(deployed)).recoverWithSig(address(0), 1 ether, address(0xD158), 1, badSig);
  }

  // ── Immutables exposed
  // ────────────────────────────────────────────────

  function test_ImmutablesExposed() public {
    bytes32 recipientHash = bytes32(uint256(0x8888));
    address deployed = _deploy(recipientHash);

    assertEq(StealthDeposit(payable(deployed)).recoveryAddress(), recoveryAddr);
    assertEq(StealthDeposit(payable(deployed)).bridgeToken(), address(token));
    assertEq(StealthDeposit(payable(deployed)).recipientHash(), recipientHash);
    assertEq(StealthDeposit(payable(deployed)).portal(), address(portal));
  }

  // ── Factory event still matches
  // ───────────────────────────────────────

  function test_FactoryEmitsEvent() public {
    bytes32 recipientHash = bytes32(uint256(0x7777));
    bytes32 salt = factory.computeSalt(recipientHash, recoveryAddr, address(token));
    address predicted = factory.computeAddress(salt, recipientHash, recoveryAddr, address(token), address(portal));

    vm.expectEmit(true, true, false, true);
    emit StealthDepositFactory.StealthDepositDeployed(
      predicted, recipientHash, recoveryAddr, address(token), address(portal)
    );
    factory.deploy(salt, recipientHash, recoveryAddr, address(token), address(portal));
  }

  // ── Duplicate salt still reverts
  // ──────────────────────────────────────

  function test_DuplicateSaltReverts() public {
    bytes32 recipientHash = bytes32(uint256(0x5555));
    bytes32 salt = factory.computeSalt(recipientHash, recoveryAddr, address(token));

    factory.deploy(salt, recipientHash, recoveryAddr, address(token), address(portal));
    vm.expectRevert();
    factory.deploy(salt, recipientHash, recoveryAddr, address(token), address(portal));
  }
}

/// @notice Helper to force-send ETH via selfdestruct
contract ForceETH {
  constructor(address payable _target) payable {
    selfdestruct(_target);
  }
}
