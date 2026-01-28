// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

import {IObsidionTokenPortal} from "./interfaces/IObsidionTokenPortal.sol";

/**
 * @title BridgePolicy
 * @notice EIP-7702 delegation contract for Aztec bridge deposits
 * @dev This contract is deployed ONCE. Multiple EOAs delegate to this single instance.
 *      Each EOA has its own storage (recipientHash, initialized) via delegation.
 *
 * IMPORTANT: All storage in this contract is per-EOA, not shared!
 * When an EOA delegates to this contract:
 * - `address(this)` returns the EOA address
 * - Storage reads/writes go to the EOA's storage slots
 * - `msg.sender` is the transaction sender (usually relayer)
 *
 * Security model:
 * - User signs init params → relayer cannot substitute recipientHash
 * - recipientHash is computed internally from components (not passed pre-computed)
 * - Funds can only go to the committed Aztec recipient
 */
contract BridgePolicy {
    using SafeERC20 for IERC20;

    // ============ Storage (Per-EOA via delegation) ============

    /// @notice Aztec recipient hash (locked after initialization)
    /// @dev Stored in EOA's storage slot 0
    bytes32 public recipientHash;

    /// @notice Initialization flag
    /// @dev Stored in EOA's storage slot 1
    bool public initialized;

    // ============ Shared State (On Policy Contract) ============
    // Note: These are stored in the POLICY CONTRACT's storage, not per-EOA
    // We use a different pattern to access shared state

    /// @notice Policy contract address (set at deployment)
    address public immutable policyAddress;

    /// @notice Admin for managing portal allowlist
    address public admin;

    /// @notice Allowlisted portals (stored in policy contract storage)
    mapping(address => bool) public allowedPortals;

    // ============ Constants ============

    /// @notice Domain separator magic: "OBSIDION_BRIDGE\0" (16 bytes)
    bytes16 private constant DOMAIN_MAGIC = bytes16("OBSIDION_BRIDGE");

    // ============ Errors ============

    error AlreadyInitialized();
    error NotInitialized();
    error PortalNotAllowed(address portal);
    error OnlyAdmin();
    error ZeroRecipientHash();
    error InvalidUserSignature();

    // ============ Events ============

    event Initialized(address indexed eoa, bytes32 recipientHash);
    event SweptToAztec(address indexed eoa, address indexed portal, uint256 amount, bytes32 recipientHash);
    event PortalAllowlistUpdated(address indexed portal, bool allowed);

    // ============ Constructor ============

    constructor(address _admin) {
        policyAddress = address(this);
        admin = _admin;
    }

    // ============ Modifiers ============

    modifier onlyAdmin() {
        // Must read admin from policy contract storage, not EOA storage
        if (msg.sender != BridgePolicy(policyAddress).admin()) {
            revert OnlyAdmin();
        }
        _;
    }

    // ============ Admin Functions ============

    /**
     * @notice Add or remove a portal from the allowlist
     * @dev Only callable by admin, modifies POLICY CONTRACT storage
     */
    function setPortalAllowed(address portal, bool allowed) external onlyAdmin {
        allowedPortals[portal] = allowed;
        emit PortalAllowlistUpdated(portal, allowed);
    }

    // ============ Helper Functions ============

    /**
     * @notice Compute recipientHash with domain separator for collision resistance
     * @dev Layout (84 bytes): DOMAIN_MAGIC(16) || chainId(8) || portal(20) || recipient(32) || index(8)
     * @param _portal The TokenPortal address
     * @param _recipient The Aztec recipient address (bytes32)
     * @param _derivationIndex The EOA derivation index (used as nonce)
     * @return The recipientHash (Field-compatible, < 2^254)
     */
    function computeRecipientHash(address _portal, bytes32 _recipient, uint64 _derivationIndex)
        public
        view
        returns (bytes32)
    {
        return _sha256ToField(
            abi.encodePacked(
                DOMAIN_MAGIC, // 16 bytes
                uint64(block.chainid), // 8 bytes
                _portal, // 20 bytes
                _recipient, // 32 bytes
                _derivationIndex // 8 bytes
            )
        );
    }

    /**
     * @notice Compute sha256 hash and convert to Aztec Field (< 2^254)
     * @dev Truncates one byte by prepending a zero byte (matches Noir's to_be_bytes)
     */
    function _sha256ToField(bytes memory _data) internal pure returns (bytes32) {
        return bytes32(bytes.concat(new bytes(1), bytes31(sha256(_data))));
    }

    // ============ EOA Functions (Called via Delegation) ============

    /**
     * @notice Initialize the EOA with a locked recipient hash
     * @dev Called once during onboarding. Can be in same tx as delegation.
     *      Computes recipientHash internally from components (more secure than accepting pre-computed).
     *      SECURITY: Requires user signature over init params to prevent relayer substitution attack.
     * @param _recipient The Aztec recipient address (bytes32)
     * @param _derivationIndex The EOA derivation index (used as nonce in recipientHash)
     * @param _portal The TokenPortal address to use
     * @param _token The ERC20 token address
     * @param userSignature User's signature over (eoa, recipient, derivationIndex, portal, token)
     */
    function initRecipientHash(
        bytes32 _recipient,
        uint64 _derivationIndex,
        address _portal,
        address _token,
        bytes calldata userSignature
    ) external {
        // These read from EOA's storage (via delegation)
        if (initialized) {
            revert AlreadyInitialized();
        }
        if (_recipient == bytes32(0)) {
            revert ZeroRecipientHash();
        }

        // SECURITY: Verify user signed these exact parameters
        // This prevents relayer from substituting their own recipient/index
        bytes32 digest = keccak256(
            abi.encodePacked(
                address(this), // EOA address (prevents replay to other EOAs)
                _recipient,
                _derivationIndex,
                _portal,
                _token
            )
        );

        address signer = ECDSA.recover(digest, userSignature);
        if (signer != address(this)) {
            revert InvalidUserSignature();
        }

        // Compute recipientHash internally (cannot be tampered by relayer)
        bytes32 _recipientHash = computeRecipientHash(_portal, _recipient, _derivationIndex);

        // Write to EOA's storage
        recipientHash = _recipientHash;
        initialized = true;

        emit Initialized(address(this), _recipientHash);
    }

    /**
     * @notice Sweep all tokens to Aztec via the portal
     * @dev Called by relayer. Executes in EOA's context via delegation.
     *      The portal sees msg.sender = EOA, so transferFrom works.
     *
     *      PERMISSIVE REUSE POLICY: This function does NOT enforce single-use.
     *      Multiple deposits to the same EOA are allowed but become L1-linkable.
     *      This is intentional - funds are never stuck, but privacy is reduced on reuse.
     *
     * @param portal The TokenPortal to use for bridging
     */
    function sweepToAztec(address portal) external {
        // Read from EOA's storage
        if (!initialized) {
            revert NotInitialized();
        }

        // Check portal is allowed (read from policy contract storage)
        if (!BridgePolicy(policyAddress).allowedPortals(portal)) {
            revert PortalNotAllowed(portal);
        }

        // Get the recipientHash from EOA storage (set during init)
        bytes32 _recipientHash = recipientHash;

        // Determine token and balance
        IERC20 token = IObsidionTokenPortal(portal).underlying();
        uint256 amount = token.balanceOf(address(this));

        if (amount == 0) {
            return; // Nothing to sweep
        }

        // Safe approve pattern (reset to 0 first for tokens that require it)
        token.forceApprove(portal, amount);

        // Bridge to Aztec - portal will transferFrom(this, portal, amount)
        IObsidionTokenPortal(portal).depositToAztec(_recipientHash, amount);

        emit SweptToAztec(address(this), portal, amount, _recipientHash);
    }
}
