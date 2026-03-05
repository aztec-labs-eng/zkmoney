// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Test, console} from "forge-std/Test.sol";
import {BridgePolicy} from "../contracts/BridgePolicy.sol";
import {ObsidionTokenPortal} from "../contracts/ObsidionTokenPortal.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

library DataStructures {
    struct L2Actor {
        bytes32 actor;
        uint256 version;
    }

    struct L1Actor {
        address actor;
        uint256 chainId;
    }

    struct L2ToL1Msg {
        L2Actor sender;
        L1Actor recipient;
        bytes32 content;
    }
}

// Mock ERC20 token for testing
contract MockERC20 is IERC20 {
    string public name = "Mock Token";
    string public symbol = "MOCK";
    uint8 public decimals = 18;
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

// Mock Registry for testing
contract MockRegistry {
    address public rollup;

    constructor(address _rollup) {
        rollup = _rollup;
    }

    function getCanonicalRollup() external view returns (address) {
        return rollup;
    }
}

// Mock Outbox for testing
contract MockOutbox {
    function consume(DataStructures.L2ToL1Msg memory, uint256, uint256, bytes32[] calldata) external {}
}

// Mock Rollup for testing
contract MockRollup {
    MockInbox public inbox;
    MockOutbox public outbox;
    uint256 public version = 1;

    constructor() {
        inbox = new MockInbox();
        outbox = new MockOutbox();
    }

    function getInbox() external view returns (MockInbox) {
        return inbox;
    }

    function getOutbox() external view returns (MockOutbox) {
        return outbox;
    }

    function getVersion() external view returns (uint256) {
        return version;
    }
}

// Mock Inbox for testing
contract MockInbox {
    uint256 public messageCount;

    event L2MessageSent(bytes32 indexed actor, uint256 version, bytes32 content, bytes32 secretHash);

    function sendL2Message(DataStructures.L2Actor memory _recipient, bytes32 _content, bytes32 _secretHash)
        external
        returns (bytes32, uint256)
    {
        messageCount++;
        emit L2MessageSent(_recipient.actor, _recipient.version, _content, _secretHash);
        return (keccak256(abi.encode(_recipient, _content, _secretHash)), messageCount - 1);
    }
}

contract BridgePolicyTest is Test {
    BridgePolicy public policy;
    ObsidionTokenPortal public portal;
    MockERC20 public token;
    MockRegistry public registry;
    MockRollup public rollup;

    address public admin = address(1);
    address public relayer = address(2);
    uint256 public userPrivateKey = 0x1234;
    address public user;

    bytes32 public l2Bridge = bytes32(uint256(0x5678));

    function setUp() public {
        user = vm.addr(userPrivateKey);

        // Deploy mock infrastructure
        rollup = new MockRollup();
        registry = new MockRegistry(address(rollup));
        token = new MockERC20();

        // Deploy bridge contracts
        policy = new BridgePolicy(admin);
        portal = new ObsidionTokenPortal();
        portal.initialize(address(registry), address(token), l2Bridge, admin);

        // Admin allows the portal
        vm.prank(admin);
        policy.setPortalAllowed(address(portal), true);
    }

    function test_ComputeRecipientHash() public view {
        bytes32 recipient = bytes32(uint256(0xabcd));
        uint64 derivationIndex = 0;

        bytes32 hash = policy.computeRecipientHash(address(portal), recipient, derivationIndex);

        // Should be deterministic
        bytes32 hash2 = policy.computeRecipientHash(address(portal), recipient, derivationIndex);
        assertEq(hash, hash2);

        // Should be different for different indices
        bytes32 hash3 = policy.computeRecipientHash(address(portal), recipient, 1);
        assertTrue(hash != hash3);

        // Top byte should be 0 for Field compatibility
        assertEq(uint8(hash[0]), 0);
    }

    function test_InitRecipientHash() public {
        bytes32 recipient = bytes32(uint256(0xabcd));
        uint64 derivationIndex = 0;

        // Compute recipientHash first (done off-chain in real flow)
        bytes32 recipientHash = policy.computeRecipientHash(address(portal), recipient, derivationIndex);

        // Create user signature over (user, recipientHash) - privacy preserving!
        bytes32 digest = keccak256(abi.encodePacked(user, recipientHash));

        (uint8 v, bytes32 r, bytes32 s) = vm.sign(userPrivateKey, digest);
        bytes memory signature = abi.encodePacked(r, s, v);

        // Set code on user address (simulating EIP-7702 delegation)
        vm.etch(user, address(policy).code);

        // Call init as the user (via delegation) - only hash goes on-chain!
        vm.prank(user);
        BridgePolicy(user).initRecipientHash(recipientHash, signature);

        // Verify storage was set
        assertTrue(BridgePolicy(user).initialized());
        assertEq(BridgePolicy(user).recipientHash(), recipientHash);
    }

    function test_InitRecipientHash_RevertOnDoubleInit() public {
        bytes32 recipient = bytes32(uint256(0xabcd));
        uint64 derivationIndex = 0;

        bytes32 recipientHash = policy.computeRecipientHash(address(portal), recipient, derivationIndex);
        bytes32 digest = keccak256(abi.encodePacked(user, recipientHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(userPrivateKey, digest);
        bytes memory signature = abi.encodePacked(r, s, v);

        vm.etch(user, address(policy).code);

        vm.prank(user);
        BridgePolicy(user).initRecipientHash(recipientHash, signature);

        // Try to init again
        vm.prank(user);
        vm.expectRevert(BridgePolicy.AlreadyInitialized.selector);
        BridgePolicy(user).initRecipientHash(recipientHash, signature);
    }

    function test_InitRecipientHash_RevertOnInvalidSignature() public {
        bytes32 recipient = bytes32(uint256(0xabcd));
        uint64 derivationIndex = 0;

        bytes32 recipientHash = policy.computeRecipientHash(address(portal), recipient, derivationIndex);

        // Sign with wrong private key
        uint256 wrongKey = 0x9999;
        bytes32 digest = keccak256(abi.encodePacked(user, recipientHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(wrongKey, digest);
        bytes memory signature = abi.encodePacked(r, s, v);

        vm.etch(user, address(policy).code);

        vm.prank(user);
        vm.expectRevert(BridgePolicy.InvalidUserSignature.selector);
        BridgePolicy(user).initRecipientHash(recipientHash, signature);
    }

    function test_SweepToAztec() public {
        // First init the EOA
        bytes32 recipient = bytes32(uint256(0xabcd));
        uint64 derivationIndex = 0;

        bytes32 recipientHash = policy.computeRecipientHash(address(portal), recipient, derivationIndex);
        bytes32 digest = keccak256(abi.encodePacked(user, recipientHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(userPrivateKey, digest);
        bytes memory signature = abi.encodePacked(r, s, v);

        vm.etch(user, address(policy).code);

        vm.prank(user);
        BridgePolicy(user).initRecipientHash(recipientHash, signature);

        // Mint tokens to user EOA
        uint256 amount = 1000 ether;
        token.mint(user, amount);
        assertEq(token.balanceOf(user), amount);

        // Sweep tokens
        vm.prank(relayer);
        BridgePolicy(user).sweepToAztec(address(portal));

        // Verify tokens moved to portal
        assertEq(token.balanceOf(user), 0);
        assertEq(token.balanceOf(address(portal)), amount);
    }

    function test_SweepToAztec_RevertIfNotInitialized() public {
        vm.etch(user, address(policy).code);

        vm.prank(relayer);
        vm.expectRevert(BridgePolicy.NotInitialized.selector);
        BridgePolicy(user).sweepToAztec(address(portal));
    }

    function test_SweepToAztec_RevertIfPortalNotAllowed() public {
        // Init
        bytes32 recipient = bytes32(uint256(0xabcd));
        uint64 derivationIndex = 0;

        bytes32 recipientHash = policy.computeRecipientHash(address(portal), recipient, derivationIndex);
        bytes32 digest = keccak256(abi.encodePacked(user, recipientHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(userPrivateKey, digest);
        bytes memory signature = abi.encodePacked(r, s, v);

        vm.etch(user, address(policy).code);

        vm.prank(user);
        BridgePolicy(user).initRecipientHash(recipientHash, signature);

        // Try to sweep with a different portal
        address fakePortal = address(0x9999);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(BridgePolicy.PortalNotAllowed.selector, fakePortal));
        BridgePolicy(user).sweepToAztec(fakePortal);
    }

    function test_SetPortalAllowed_OnlyAdmin() public {
        address newPortal = address(0x7777);

        // Non-admin cannot set
        vm.prank(relayer);
        vm.expectRevert(BridgePolicy.OnlyAdmin.selector);
        policy.setPortalAllowed(newPortal, true);

        // Admin can set
        vm.prank(admin);
        policy.setPortalAllowed(newPortal, true);
        assertTrue(policy.allowedPortals(newPortal));
    }
}
