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

// Minimal mock portal that records deposits
contract MockPortal {
    IERC20 public underlying;
    bytes32 public lastRecipientHash;
    uint256 public lastAmount;
    uint256 public depositCount;

    constructor(address _token) {
        underlying = IERC20(_token);
    }

    function depositToAztec(bytes32 recipientHash, uint256 amount, uint256 nonce) external returns (bytes32 key, uint256 index) {
        underlying.transferFrom(msg.sender, address(this), amount);
        lastRecipientHash = recipientHash;
        lastAmount = amount;
        depositCount++;
        key = keccak256(abi.encodePacked(recipientHash, amount, depositCount));
        index = depositCount;
    }
}

contract StealthDepositTest is Test {
    StealthDepositFactory public factory;
    MockERC20 public token;
    MockPortal public portal;
    address public recoveryAddr;

    function setUp() public {
        factory = new StealthDepositFactory();
        token = new MockERC20();
        portal = new MockPortal(address(token));
        recoveryAddr = address(0xBEEF);
    }

    // ── computeAddress matches actual deployment ──────────────────────────────

    function test_ComputeAddressMatchesDeployment() public {
        bytes32 recipientHash = bytes32(uint256(0x1234));
        bytes32 salt = factory.computeSalt(recipientHash, recoveryAddr, address(token));

        // Compute predicted address
        address predicted = factory.computeAddress(
            salt, recipientHash, recoveryAddr, address(token), address(portal)
        );

        // Fund the predicted address with tokens
        token.mint(predicted, 1000e6);

        // Deploy
        address actual = factory.deploy(salt, recipientHash, recoveryAddr, address(token), address(portal));

        // Addresses must match
        assertEq(actual, predicted, "CREATE2 address mismatch");
    }

    // ── Constructor sweeps tokens to portal ───────────────────────────────────

    function test_ConstructorSweepsTokens() public {
        bytes32 recipientHash = bytes32(uint256(0xABCD));
        bytes32 salt = factory.computeSalt(recipientHash, recoveryAddr, address(token));
        address predicted = factory.computeAddress(
            salt, recipientHash, recoveryAddr, address(token), address(portal)
        );

        uint256 amount = 500e6;
        token.mint(predicted, amount);

        factory.deploy(salt, recipientHash, recoveryAddr, address(token), address(portal));

        // Tokens should have been swept to the portal
        assertEq(token.balanceOf(address(portal)), amount, "portal should have received tokens");
        assertEq(token.balanceOf(predicted), 0, "deposit address should have zero balance");
        assertEq(portal.lastRecipientHash(), recipientHash, "portal should have correct recipientHash");
        assertEq(portal.lastAmount(), amount, "portal should have correct amount");
    }

    // ── Zero-balance deploy is no-op ──────────────────────────────────────────

    function test_ZeroBalanceDeployIsNoOp() public {
        bytes32 recipientHash = bytes32(uint256(0xDEAD));
        bytes32 salt = factory.computeSalt(recipientHash, recoveryAddr, address(token));

        // Deploy without funding — should not revert
        factory.deploy(salt, recipientHash, recoveryAddr, address(token), address(portal));

        // No tokens should have been sent to portal
        assertEq(portal.depositCount(), 0, "no deposits should have been made");
    }

    // ── recover() only callable by recoveryAddress ──────────────────────────────

    function test_RecoverOnlyRecoveryAddress() public {
        bytes32 recipientHash = bytes32(uint256(0x9999));
        bytes32 salt = factory.computeSalt(recipientHash, recoveryAddr, address(token));

        // Deploy the stealth deposit (no tokens, so no sweep)
        address deployed = factory.deploy(salt, recipientHash, recoveryAddr, address(token), address(portal));

        // Send some tokens to the deployed contract (simulating wrong token)
        token.mint(deployed, 100e6);

        // Non-recovery address should fail
        vm.prank(address(0xBAD));
        vm.expectRevert("only recoveryAddress");
        StealthDeposit(deployed).recover(address(token), 100e6);

        // Recovery address should succeed
        vm.prank(recoveryAddr);
        StealthDeposit(deployed).recover(address(token), 100e6);
        assertEq(token.balanceOf(recoveryAddr), 100e6, "recovery address should have recovered tokens");
    }

    // ── Duplicate salt reverts ────────────────────────────────────────────────

    function test_DuplicateSaltReverts() public {
        bytes32 recipientHash = bytes32(uint256(0x5555));
        bytes32 salt = factory.computeSalt(recipientHash, recoveryAddr, address(token));

        // First deploy succeeds
        factory.deploy(salt, recipientHash, recoveryAddr, address(token), address(portal));

        // Second deploy with same salt reverts
        vm.expectRevert();
        factory.deploy(salt, recipientHash, recoveryAddr, address(token), address(portal));
    }

    // ── Different params produce different addresses ──────────────────────────

    function test_DifferentParamsDifferentAddresses() public view {
        bytes32 hash1 = bytes32(uint256(0x1111));
        bytes32 hash2 = bytes32(uint256(0x2222));

        bytes32 salt1 = factory.computeSalt(hash1, recoveryAddr, address(token));
        bytes32 salt2 = factory.computeSalt(hash2, recoveryAddr, address(token));

        address addr1 = factory.computeAddress(
            salt1, hash1, recoveryAddr, address(token), address(portal)
        );
        address addr2 = factory.computeAddress(
            salt2, hash2, recoveryAddr, address(token), address(portal)
        );

        assertTrue(addr1 != addr2, "different recipientHash should give different addresses");
    }

    // ── Factory emits event ───────────────────────────────────────────────────

    function test_FactoryEmitsEvent() public {
        bytes32 recipientHash = bytes32(uint256(0x7777));
        bytes32 salt = factory.computeSalt(recipientHash, recoveryAddr, address(token));
        address predicted = factory.computeAddress(
            salt, recipientHash, recoveryAddr, address(token), address(portal)
        );

        vm.expectEmit(true, true, false, true);
        emit StealthDepositFactory.StealthDepositDeployed(
            predicted, recipientHash, recoveryAddr, address(token), address(portal)
        );

        factory.deploy(salt, recipientHash, recoveryAddr, address(token), address(portal));
    }

    // ── Recovery address is immutable ───────────────────────────────────────────

    function test_RecoveryAddressIsImmutable() public {
        bytes32 recipientHash = bytes32(uint256(0x8888));
        bytes32 salt = factory.computeSalt(recipientHash, recoveryAddr, address(token));

        address deployed = factory.deploy(salt, recipientHash, recoveryAddr, address(token), address(portal));
        assertEq(StealthDeposit(deployed).recoveryAddress(), recoveryAddr, "recoveryAddress should match");
    }

    // ── recoverETH() only callable by recoveryAddress ─────────────────────────

    function test_RecoverETH() public {
        bytes32 recipientHash = bytes32(uint256(0xAAAA));
        bytes32 salt = factory.computeSalt(recipientHash, recoveryAddr, address(token));

        address deployed = factory.deploy(salt, recipientHash, recoveryAddr, address(token), address(portal));

        // Force ETH into the contract via a self-destructing contract
        vm.deal(address(this), 1 ether);
        ForceETH forcer = new ForceETH{value: 1 ether}(payable(deployed));
        // Silence unused variable warning
        assembly { pop(forcer) }

        assertEq(deployed.balance, 1 ether, "contract should have 1 ETH");

        // Non-recovery address should fail
        vm.prank(address(0xBAD));
        vm.expectRevert("only recoveryAddress");
        StealthDeposit(deployed).recoverETH();

        // Recovery address should succeed
        uint256 balBefore = recoveryAddr.balance;
        vm.prank(recoveryAddr);
        StealthDeposit(deployed).recoverETH();
        assertEq(recoveryAddr.balance - balBefore, 1 ether, "recovery address should have recovered ETH");
        assertEq(deployed.balance, 0, "contract should have zero ETH");
    }
}

/// @notice Helper to force-send ETH via selfdestruct
contract ForceETH {
    constructor(address payable _target) payable {
        selfdestruct(_target);
    }
}
