// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {IObsidionTokenPortal} from "./interfaces/IObsidionTokenPortal.sol";

/**
 * @title ObsidionTokenPortal
 * @notice L1 portal for bridging ERC20 tokens to Aztec L2 with recipientHash authorization
 * @dev This portal differs from Aztec's standard TokenPortal:
 *      - Uses NO_SECRET design with dual-layer protection
 *      - recipientHash = sha256ToField(DOMAIN || chainId || portal || recipient || derivationIndex)
 *      - L2 claim verifies contentHash matches (recipientHash, amount)
 *
 * Content hash format (must match L2 exactly):
 *   sha256ToField(selector("claim(bytes32,uint256)") || recipientHash || amount)
 *
 * Secret hash:
 *   sha256ToField(abi.encode(0)) - constant, publicly known (NO_SECRET design)
 *
 * Security relies on dual protection:
 *   Layer 1: Only designated L2 bridge contract can consume messages
 *   Layer 2: contentHash includes recipientHash - wrong recipient = wrong hash = fails
 */
contract ObsidionTokenPortal is IObsidionTokenPortal {
    using SafeERC20 for IERC20;

    // ============ Events ============

    /**
     * @notice Emitted when tokens are deposited to Aztec
     * @param recipientHash Hash authorizing the L2 claim
     * @param amount Amount of tokens deposited
     * @param key Message key
     * @param index Message leaf index in the L1→L2 tree
     */
    event DepositToAztec(bytes32 indexed recipientHash, uint256 amount, bytes32 key, uint256 index);

    // ============ Constants ============

    /// @notice Constant secret hash: poseidon2Hash([Fr.ZERO], GeneratorIndex.SECRET_HASH)
    /// @dev This is publicly known - security comes from contentHash + L2 contract binding
    /// Computed using Aztec's computeSecretHash(Fr.ZERO) which uses Poseidon2
    bytes32 public constant CONSTANT_SECRET_HASH = bytes32(0x001dc7b0244cb71a4609d526300ba6771064bd046848666f7bfe577053d630c5);

    // ============ State ============

    /// @notice The Aztec registry contract
    IRegistry public registry;

    /// @notice The underlying ERC20 token
    IERC20 public override underlying;

    /// @notice The L2 bridge contract address
    bytes32 public override l2Bridge;

    /// @notice Cached rollup address (for gas optimization)
    IRollup public rollup;

    /// @notice Cached inbox address
    IInbox public inbox;

    /// @notice Cached rollup version
    uint256 public rollupVersion;

    /// @notice Whether the portal has been initialized
    bool public initialized;

    // ============ Errors ============

    error AlreadyInitialized();
    error NotInitialized();

    // ============ Constructor ============

    constructor() {
        // Empty constructor - use initialize() instead
    }

    // ============ Initializer ============

    /**
     * @notice Initialize the portal (can only be called once)
     * @param _registry The Aztec registry address
     * @param _underlying The underlying ERC20 token address
     * @param _l2Bridge The L2 bridge contract address (bytes32)
     */
    function initialize(address _registry, address _underlying, bytes32 _l2Bridge) external {
        if (initialized) {
            revert AlreadyInitialized();
        }
        
        registry = IRegistry(_registry);
        underlying = IERC20(_underlying);
        l2Bridge = _l2Bridge;
        initialized = true;

        // Cache rollup addresses
        _refreshRollupAddresses();
    }

    // ============ External Functions ============

    /**
     * @notice Deposit tokens to Aztec using recipientHash authorization
     * @dev NO_SECRET design - uses constant secret with dual-layer protection:
     *      - Layer 1: L2 bridge contract is the only allowed consumer
     *      - Layer 2: contentHash includes recipientHash for claim verification
     *
     *      Content hash: sha256ToField(selector("claim(bytes32,uint256)") || recipientHash || amount)
     *      Secret hash: CONSTANT_SECRET_HASH (publicly known)
     *
     * @param recipientHash Hash of (DOMAIN || chainId || portal || recipient || derivationIndex)
     * @param amount Amount of tokens to deposit
     * @return key The message key
     * @return index The message leaf index
     */
    function depositToAztec(bytes32 recipientHash, uint256 amount)
        external
        override
        returns (bytes32 key, uint256 index)
    {
        if (!initialized) {
            revert NotInitialized();
        }

        // Refresh rollup addresses if needed (handles rollup upgrades)
        _maybeRefreshRollupAddresses();

        // Compute content hash following PLAN spec:
        // sha256ToField(abi.encodeWithSignature("claim(bytes32,uint256)", recipientHash, amount))
        bytes32 contentHash = _sha256ToField(
            abi.encodeWithSignature("claim(bytes32,uint256)", recipientHash, amount)
        );

        // Hold the tokens in the portal
        underlying.safeTransferFrom(msg.sender, address(this), amount);

        // Send L1→L2 message with constant secret hash (NO_SECRET design)
        // Security comes from contentHash verification, not secret knowledge
        (key, index) = inbox.sendL2Message(
            DataStructures.L2Actor({actor: l2Bridge, version: rollupVersion}),
            contentHash,
            CONSTANT_SECRET_HASH
        );

        emit DepositToAztec(recipientHash, amount, key, index);
    }

    // ============ Internal Functions ============

    /**
     * @notice Refresh cached rollup addresses
     */
    function _refreshRollupAddresses() internal {
        rollup = IRollup(address(registry.getCanonicalRollup()));
        inbox = rollup.getInbox();
        rollupVersion = rollup.getVersion();
    }

    /**
     * @notice Refresh rollup addresses if version changed
     */
    function _maybeRefreshRollupAddresses() internal {
        if (rollup.getVersion() != rollupVersion) {
            _refreshRollupAddresses();
        }
    }

    /**
     * @notice Compute sha256 hash and convert to Aztec Field (< 2^254)
     * @dev Truncates one byte by prepending a zero byte (matches Noir's to_be_bytes)
     */
    function _sha256ToField(bytes memory _data) internal pure returns (bytes32) {
        return bytes32(bytes.concat(new bytes(1), bytes31(sha256(_data))));
    }
}

// ============ Interfaces ============

interface IRegistry {
    function getCanonicalRollup() external view returns (address);
}

interface IRollup {
    function getInbox() external view returns (IInbox);
    function getVersion() external view returns (uint256);
}

interface IInbox {
    function sendL2Message(DataStructures.L2Actor memory _recipient, bytes32 _content, bytes32 _secretHash)
        external
        returns (bytes32, uint256);
}

library DataStructures {
    struct L2Actor {
        bytes32 actor;
        uint256 version;
    }
}
