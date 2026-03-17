// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/**
 * @title DeviceLimitPortal
 * @notice L1 portal with per-device withdrawal limits instead of per-transfer assertions.
 *
 * @dev Two variants of withdraw are provided for evaluation:
 *
 *   Variant A — Simple mapping (§6 in V2 doc)
 *     `registrations[tpkmHash]` stores limits directly.
 *     The tpk_m hash is a public input to the ZK proof, so the portal can look it up.
 *     Pro: simple. Con: tpk_m hash is visible on-chain per withdrawal → privacy leak.
 *
 *   Variant B — Merkle privacy (§16 in V2 doc)
 *     Portal stores only a Merkle root of all registered keys.
 *     The ZK proof includes tpk_m as a private input + Merkle membership proof.
 *     Withdrawal tracking uses nullifier-based "slots" so the portal never sees the key.
 *     Pro: tpk_m never appears on-chain. Con: more complex, fixed withdrawal slot model.
 *
 *   Both variants share the same registration flow and deposit logic.
 *   The withdraw functions are named withdrawA / withdrawB so both can coexist for review.
 */
contract DeviceLimitPortal {
    using SafeERC20 for IERC20;

    // ═══════════════════════════════════════════════════════════════════
    //  Events
    // ═══════════════════════════════════════════════════════════════════

    event Registered(bytes32 indexed tpkmHash);
    event WithdrawFromAztec(address indexed recipient, uint256 amount);
    event AdminTransferred(address indexed prev, address indexed next);
    event LimitsUpdated(uint256 windowLimit, uint256 lifetimeLimit, uint64 windowDuration);

    // ═══════════════════════════════════════════════════════════════════
    //  Errors
    // ═══════════════════════════════════════════════════════════════════

    error AlreadyInitialized();
    error NotInitialized();
    error NotAdmin();
    error AlreadyRegistered();
    error NotRegistered();
    error WindowLimitExceeded();
    error LifetimeLimitExceeded();
    error InvalidZkProof();

    error NullifierAlreadyUsed();

    // ═══════════════════════════════════════════════════════════════════
    //  Types
    // ═══════════════════════════════════════════════════════════════════

    /// @notice Registration record for Variant A (simple mapping).
    struct Registration {
        uint64 registeredAt;        // 0 = not registered
        uint256 totalWithdrawn;
        uint256 windowWithdrawn;
        uint64 windowStart;
    }

    // ═══════════════════════════════════════════════════════════════════
    //  Immutables / constants
    // ═══════════════════════════════════════════════════════════════════

    /// @dev Merkle tree height for Variant B registration tree. 2^20 ≈ 1M registrations.
    uint256 public constant REG_TREE_HEIGHT = 20;

    // ═══════════════════════════════════════════════════════════════════
    //  State — shared
    // ═══════════════════════════════════════════════════════════════════

    bool public initialized;

    /// @notice Admin address — the server that registers users on-chain.
    ///         The server verifies App Attest + DeviceCheck off-chain, then calls
    ///         register() directly. Users never interact with L1.
    address public admin;

    IRegistry public registry;
    IERC20 public underlying;
    bytes32 public l2Bridge;
    IRollup public rollup;
    IOutbox public outbox;
    IInbox public inbox;
    uint256 public rollupVersion;

    /// @notice UltraHonk proof verifier contract.
    IHonkVerifier public verifier;

    // --- Variant A limits ---

    /// @notice Per-key rolling window limit (e.g. 2000e6 for 2000 USDC).
    uint256 public perKeyWindowLimit;

    /// @notice Per-key lifetime limit (e.g. 50000e6 for 50000 USDC).
    uint256 public perKeyLifetimeLimit;

    /// @notice Rolling window duration in seconds (e.g. 30 days).
    uint64 public windowDuration;

    // --- Variant B+ global config (passed as public inputs to the ZK circuit) ---

    /// @notice Max amount per withdrawal (e.g. 2000e6 for 2000 USDC).
    uint256 public perWithdrawLimit;

    /// @notice Lifetime slot cap per user (e.g. 25).
    uint64 public maxSlots;

    /// @notice Number of schedule tiers. Fixed at 4 (must match circuit's SCHEDULE_TIERS).
    uint256 public constant SCHEDULE_TIERS = 4;

    /// @notice Elapsed-time thresholds (seconds) for progressive slot unlocking.
    ///         e.g. [0, 2592000, 7776000, 15552000] = [0, 30d, 90d, 180d]
    uint64[SCHEDULE_TIERS] public scheduleThresholds;

    /// @notice Cumulative slots unlocked per tier.
    ///         e.g. [3, 6, 13, 25]
    uint64[SCHEDULE_TIERS] public scheduleSlots;

    // ═══════════════════════════════════════════════════════════════════
    //  State — Variant A (simple mapping)
    // ═══════════════════════════════════════════════════════════════════

    mapping(bytes32 tpkmHash => Registration) public registrations;

    // ═══════════════════════════════════════════════════════════════════
    //  State — Variant B (Merkle privacy)
    // ═══════════════════════════════════════════════════════════════════

    /// @notice Merkle root of all registered tpk_m hashes.
    bytes32 public registeredRoot;

    /// @notice Number of registered keys (= next leaf index).
    uint256 public registrationCount;

    /// @notice Frontier for incremental Merkle tree (one hash per level).
    bytes32[REG_TREE_HEIGHT] public frontier;

    /// @notice Nullifier set for Variant B. Each withdrawal consumes a nullifier
    ///         derived from (tpk_m, slotIndex) inside the ZK circuit.
    mapping(bytes32 nullifier => bool) public usedNullifiers;

    // ═══════════════════════════════════════════════════════════════════
    //  Modifiers
    // ═══════════════════════════════════════════════════════════════════

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin();
        _;
    }

    // ═══════════════════════════════════════════════════════════════════
    //  Initialization
    // ═══════════════════════════════════════════════════════════════════

    function initialize(
        address _registry,
        address _underlying,
        bytes32 _l2Bridge,
        address _admin,
        address _verifier,
        // Variant A config
        uint256 _perKeyWindowLimit,
        uint256 _perKeyLifetimeLimit,
        uint64 _windowDuration,
        // Variant B+ config
        uint256 _perWithdrawLimit,
        uint64 _maxSlots,
        uint64[SCHEDULE_TIERS] calldata _scheduleThresholds,
        uint64[SCHEDULE_TIERS] calldata _scheduleSlots
    ) external {
        if (initialized) revert AlreadyInitialized();

        registry = IRegistry(_registry);
        underlying = IERC20(_underlying);
        l2Bridge = _l2Bridge;
        admin = _admin;
        verifier = IHonkVerifier(_verifier);

        // Variant A
        perKeyWindowLimit = _perKeyWindowLimit;
        perKeyLifetimeLimit = _perKeyLifetimeLimit;
        windowDuration = _windowDuration;

        // Variant B+
        perWithdrawLimit = _perWithdrawLimit;
        maxSlots = _maxSlots;
        scheduleThresholds = _scheduleThresholds;
        scheduleSlots = _scheduleSlots;

        initialized = true;

        _refreshRollupAddresses();
    }

    // ═══════════════════════════════════════════════════════════════════
    //  Admin
    // ═══════════════════════════════════════════════════════════════════

    function transferAdmin(address _newAdmin) external onlyAdmin {
        emit AdminTransferred(admin, _newAdmin);
        admin = _newAdmin;
    }

    /// @notice Update Variant A limits.
    function setLimitsA(
        uint256 _windowLimit,
        uint256 _lifetimeLimit,
        uint64 _windowDuration
    ) external onlyAdmin {
        perKeyWindowLimit = _windowLimit;
        perKeyLifetimeLimit = _lifetimeLimit;
        windowDuration = _windowDuration;
        emit LimitsUpdated(_windowLimit, _lifetimeLimit, _windowDuration);
    }

    /// @notice Update Variant B+ schedule config.
    ///         Consider adding a timelock to prevent a compromised admin
    ///         from silently weakening limits.
    function setScheduleB(
        uint256 _perWithdrawLimit,
        uint64 _maxSlots,
        uint64[SCHEDULE_TIERS] calldata _scheduleThresholds,
        uint64[SCHEDULE_TIERS] calldata _scheduleSlots
    ) external onlyAdmin {
        perWithdrawLimit = _perWithdrawLimit;
        maxSlots = _maxSlots;
        scheduleThresholds = _scheduleThresholds;
        scheduleSlots = _scheduleSlots;
    }

    // ═══════════════════════════════════════════════════════════════════
    //  Registration (shared by both variants)
    // ═══════════════════════════════════════════════════════════════════

    /**
     * @notice Register a user's tpk_m. Called by the server (admin) directly.
     *
     * @dev The server has already verified App Attest + DeviceCheck off-chain.
     *   The user never interacts with L1 — the server pays gas and submits
     *   the registration tx. No on-chain signature verification needed since
     *   the caller IS the trusted admin.
     *
     *   Flow:
     *   1. App sends (deviceToken, tpk_m, attestation) to server
     *   2. Server verifies App Attest chain + DeviceCheck bit0 == false
     *   3. Server sets bit0 = true via Apple API
     *   4. Server calls this function
     *
     * @param _tpkmHash  Hash of tpk_m.
     */
    function register(bytes32 _tpkmHash) external onlyAdmin {
        if (!initialized) revert NotInitialized();

        // --- Variant A: simple mapping ---
        if (registrations[_tpkmHash].registeredAt != 0) revert AlreadyRegistered();
        registrations[_tpkmHash] = Registration({
            registeredAt: uint64(block.timestamp),
            totalWithdrawn: 0,
            windowWithdrawn: 0,
            windowStart: uint64(block.timestamp)
        });

        // --- Variant B+: append to Merkle tree ---
        // Leaf = H(tpkmHash, block.timestamp) — timestamp baked in for time-gating
        _insertLeaf(keccak256(abi.encodePacked(_tpkmHash, block.timestamp)));

        emit Registered(_tpkmHash);
    }

    // ═══════════════════════════════════════════════════════════════════
    //  Deposits (vague — stealth address model, not fully crystallized)
    // ═══════════════════════════════════════════════════════════════════

    /**
     * @notice Accept swept tokens from a stealth address after L2 claim is proven.
     *
     * @dev Stealth deposit flow (high-level):
     *   1. Sender transfers ERC-20 to a CREATE2 stealth address (deterministic, no private key)
     *   2. Recipient claims on L2 (mechanism TBD — storage proofs or L1→L2 message)
     *   3. L2 epoch is proven on L1 → sweep-authorization message enters Outbox
     *   4. Bot deploys SweepExecutor via CREATE2 which calls this function
     *
     * TODO: finalize stealth address + sweep mechanism
     */
    function depositFromSweep(
        uint256 _amount,
        uint256 _checkpointNumber,
        uint256 _leafIndex,
        bytes32[] calldata _path
    ) external {
        if (!initialized) revert NotInitialized();

        // Consume L2→L1 sweep-authorization message
        DataStructures.L2ToL1Msg memory message = DataStructures.L2ToL1Msg({
            sender: DataStructures.L2Actor({actor: l2Bridge, version: rollupVersion}),
            recipient: DataStructures.L1Actor({actor: address(this), chainId: block.chainid}),
            content: _sha256ToField(
                abi.encodeWithSignature("depositFromSweep(uint256)", _amount)
            )
        });
        outbox.consume(message, _checkpointNumber, _leafIndex, _path);

        // Pull tokens from caller (the SweepExecutor)
        underlying.safeTransferFrom(msg.sender, address(this), _amount);
    }

    // ═══════════════════════════════════════════════════════════════════
    //  Withdraw — Variant A (simple mapping, tpkmHash visible)
    // ═══════════════════════════════════════════════════════════════════

    /**
     * @notice Withdraw tokens with per-key limits. tpkmHash is a public input.
     *
     * @dev ZK proof public inputs (Variant A):
     *   [0] tpkmHash    — binds proof to a registered key (portal looks up limits)
     *   [1] contentHash       — binds proof to this specific L2→L1 exit message
     *
     *   ZK proof private inputs:
     *   - tpkmSecret   — proves ownership
     *   - aztecAddress        — derived from the same master secret (tpk_m is part of address derivation)
     *
     *   The circuit proves:
     *   1. I know tpkmSecret such that tpk_m = pubkey(tpkmSecret) and H(tpk_m) == tpkmHash
     *   2. The Aztec address that sent the L2→L1 exit message was derived from the same tpk_m
     *      (this binding is inherent since tpk_m is part of Aztec address derivation)
     *
     *   IMPORTANT: Without (2), an attacker who exploits L2 soundness could fabricate an exit
     *   message for any address and pair it with their own tpk_m proof. The binding
     *   between tpk_m and Aztec identity is what makes the limit meaningful.
     *
     * @param _recipient        L1 address to receive tokens
     * @param _amount           Amount to withdraw
     * @param _withCaller       Whether to bind msg.sender as expected L1 caller
     * @param _checkpointNumber L2 checkpoint containing the exit message
     * @param _leafIndex        Message leaf index in outbox tree
     * @param _path             Merkle proof for the outbox message
     * @param _tpkmHash   Public input: hash of tpk_m
     * @param _proof            UltraHonk proof bytes
     */
    function withdrawA(
        address _recipient,
        uint256 _amount,
        bool _withCaller,
        uint256 _checkpointNumber,
        uint256 _leafIndex,
        bytes32[] calldata _path,
        bytes32 _tpkmHash,
        bytes calldata _proof
    ) external {
        if (!initialized) revert NotInitialized();

        // --- 1. Check registration ---
        Registration storage reg = registrations[_tpkmHash];
        if (reg.registeredAt == 0) revert NotRegistered();


        // --- 2. Check limits ---
        _enforceWithdrawalLimits(reg, _amount);

        // --- 3. Build and consume L2→L1 message ---
        bytes32 contentHash = _sha256ToField(
            abi.encodeWithSignature(
                "withdraw(address,uint256,address)",
                _recipient,
                _amount,
                _withCaller ? msg.sender : address(0)
            )
        );

        outbox.consume(
            DataStructures.L2ToL1Msg({
                sender: DataStructures.L2Actor({actor: l2Bridge, version: rollupVersion}),
                recipient: DataStructures.L1Actor({actor: address(this), chainId: block.chainid}),
                content: contentHash
            }),
            _checkpointNumber,
            _leafIndex,
            _path
        );

        // --- 4. Verify ZK proof ---
        //
        // Public inputs:
        //   [0] = tpkmHash  (bytes32 → field)
        //   [1] = contentHash     (bytes32 → field, binds proof to this withdrawal)
        //
        // The circuit verifies:
        //   - Knowledge of the secret key behind tpk_m such that H(tpk_m) == tpkmHash
        //   - The contentHash corresponds to an exit initiated by the Aztec address
        //     derived from the same tpk_m (inherent since tpk_m is part of address derivation)
        //
        bytes32[] memory publicInputs = new bytes32[](2);
        publicInputs[0] = _tpkmHash;
        publicInputs[1] = contentHash;

        if (!verifier.verify(_proof, publicInputs)) revert InvalidZkProof();

        // --- 5. Transfer ---
        underlying.safeTransfer(_recipient, _amount);
        emit WithdrawFromAztec(_recipient, _amount);
    }

    // ═══════════════════════════════════════════════════════════════════
    //  Withdraw — Variant B (Merkle privacy, tpk_m never on-chain)
    // ═══════════════════════════════════════════════════════════════════

    /**
     * @notice Withdraw with privacy-preserving registration proof.
     *
     * @dev The portal never sees the tpk_m or its hash. All limit enforcement
     *   happens inside the ZK circuit. The portal only checks: nullifier not
     *   spent, proof valid against public inputs, Outbox message consumed.
     *
     *   Public inputs (must match withdrawal_circuit_v2.nr's main() exactly):
     *     [0]  registeredRoot
     *     [1]  nullifier
     *     [2]  contentHash
     *     [3]  amount
     *     [4]  currentTimestamp
     *     [5]  perWithdrawLimit
     *     [6]  maxSlots
     *     [7]  scheduleThresholds[0]
     *     [8]  scheduleThresholds[1]
     *     [9]  scheduleThresholds[2]
     *     [10] scheduleThresholds[3]
     *     [11] scheduleSlots[0]
     *     [12] scheduleSlots[1]
     *     [13] scheduleSlots[2]
     *     [14] scheduleSlots[3]
     *
     *   The circuit proves (user never reveals identity):
     *     1. Ownership of a tpk_m registered in the Merkle tree
     *     2. Nullifier is correctly derived from (tpk_m_secret, slotIndex)
     *     3. slotIndex < maxSlots
     *     4. slotIndex < unlocked slots based on schedule + registration time
     *     5. amount <= perWithdrawLimit
     *
     * @param _recipient        L1 address to receive tokens
     * @param _amount           Amount to withdraw
     * @param _withCaller       Whether to bind msg.sender as expected L1 caller
     * @param _checkpointNumber L2 checkpoint containing the exit message
     * @param _leafIndex        Message leaf index in outbox tree
     * @param _path             Merkle proof for the outbox message
     * @param _nullifier        Nullifier = poseidon2(tpk_m_secret, slotIndex)
     * @param _proof            UltraHonk proof bytes
     */
    function withdrawB(
        address _recipient,
        uint256 _amount,
        bool _withCaller,
        uint256 _checkpointNumber,
        uint256 _leafIndex,
        bytes32[] calldata _path,
        bytes32 _nullifier,
        bytes calldata _proof
    ) external {
        if (!initialized) revert NotInitialized();

        // --- 1. Check nullifier not already spent ---
        if (usedNullifiers[_nullifier]) revert NullifierAlreadyUsed();

        // --- 2. Build and consume L2→L1 message ---
        bytes32 contentHash = _sha256ToField(
            abi.encodeWithSignature(
                "withdraw(address,uint256,address)",
                _recipient,
                _amount,
                _withCaller ? msg.sender : address(0)
            )
        );

        outbox.consume(
            DataStructures.L2ToL1Msg({
                sender: DataStructures.L2Actor({actor: l2Bridge, version: rollupVersion}),
                recipient: DataStructures.L1Actor({actor: address(this), chainId: block.chainid}),
                content: contentHash
            }),
            _checkpointNumber,
            _leafIndex,
            _path
        );

        // --- 3. Verify ZK proof ---
        //
        // Public inputs match withdrawal_circuit_v2.nr main() signature.
        // The circuit enforces all limit checks (amount, slot bounds,
        // time-gating). The portal just passes the current config values
        // as public inputs so the verifier can confirm the proof was
        // generated against the correct schedule.
        //
        bytes32[] memory pi = new bytes32[](15);
        pi[0]  = registeredRoot;
        pi[1]  = _nullifier;
        pi[2]  = contentHash;
        pi[3]  = bytes32(_amount);
        pi[4]  = bytes32(uint256(block.timestamp));
        pi[5]  = bytes32(perWithdrawLimit);
        pi[6]  = bytes32(uint256(maxSlots));
        pi[7]  = bytes32(uint256(scheduleThresholds[0]));
        pi[8]  = bytes32(uint256(scheduleThresholds[1]));
        pi[9]  = bytes32(uint256(scheduleThresholds[2]));
        pi[10] = bytes32(uint256(scheduleThresholds[3]));
        pi[11] = bytes32(uint256(scheduleSlots[0]));
        pi[12] = bytes32(uint256(scheduleSlots[1]));
        pi[13] = bytes32(uint256(scheduleSlots[2]));
        pi[14] = bytes32(uint256(scheduleSlots[3]));

        if (!verifier.verify(_proof, pi)) revert InvalidZkProof();

        // --- 4. Burn nullifier + transfer ---
        usedNullifiers[_nullifier] = true;
        underlying.safeTransfer(_recipient, _amount);
        emit WithdrawFromAztec(_recipient, _amount);
    }

    // ═══════════════════════════════════════════════════════════════════
    //  Internal — limit enforcement (Variant A only)
    // ═══════════════════════════════════════════════════════════════════

    function _enforceWithdrawalLimits(Registration storage _reg, uint256 _amount) internal {
        // Lifetime limit
        if (_reg.totalWithdrawn + _amount > perKeyLifetimeLimit) revert LifetimeLimitExceeded();

        // Rolling window — reset if window has expired
        if (block.timestamp >= _reg.windowStart + windowDuration) {
            _reg.windowWithdrawn = 0;
            _reg.windowStart = uint64(block.timestamp);
        }

        // Window limit
        if (_reg.windowWithdrawn + _amount > perKeyWindowLimit) revert WindowLimitExceeded();

        // Update accumulators
        _reg.totalWithdrawn += _amount;
        _reg.windowWithdrawn += _amount;
    }

    // ═══════════════════════════════════════════════════════════════════
    //  Internal — Merkle tree (Variant B)
    // ═══════════════════════════════════════════════════════════════════

    /// @notice Append a leaf to the incremental Merkle tree and update registeredRoot.
    /// @dev Standard frontier-based append. O(log n) hashes per insertion.
    function _insertLeaf(bytes32 _leaf) internal {
        bytes32 current = _leaf;
        uint256 index = registrationCount;

        for (uint256 i = 0; i < REG_TREE_HEIGHT; i++) {
            if (index & 1 == 0) {
                // Left child — store in frontier and stop
                frontier[i] = current;
                // Fill remaining levels with zeros to compute root
                for (uint256 j = i + 1; j < REG_TREE_HEIGHT; j++) {
                    current = _hashPair(current, _zeros(j));
                }
                registeredRoot = current;
                registrationCount++;
                return;
            } else {
                // Right child — hash with left sibling from frontier
                current = _hashPair(frontier[i], current);
                index >>= 1;
            }
        }

        registrationCount++;
        registeredRoot = current;
    }

    /// @dev Hash two children. Using keccak256 for simplicity; production may use
    ///      poseidon2 (via precompile or library) to match the ZK circuit's hash.
    function _hashPair(bytes32 _left, bytes32 _right) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(_left, _right));
    }

    /// @dev Zero hash at level `i` of the Merkle tree (precomputed in production).
    function _zeros(uint256 /* _level */) internal pure returns (bytes32) {
        return bytes32(0);
        // TODO: precompute zero hashes per level: zeros[0] = H(0,0), zeros[1] = H(zeros[0], zeros[0]), ...
    }

    // ═══════════════════════════════════════════════════════════════════
    //  Internal — utilities
    // ═══════════════════════════════════════════════════════════════════

    function _refreshRollupAddresses() internal {
        rollup = IRollup(address(registry.getCanonicalRollup()));
        outbox = rollup.getOutbox();
        inbox = rollup.getInbox();
        rollupVersion = rollup.getVersion();
    }

    function _sha256ToField(bytes memory _data) internal pure returns (bytes32) {
        return bytes32(bytes.concat(new bytes(1), bytes31(sha256(_data))));
    }

}

// ═══════════════════════════════════════════════════════════════════════
//  Interfaces
// ═══════════════════════════════════════════════════════════════════════

interface IHonkVerifier {
    /// @notice Verify an UltraHonk proof against public inputs.
    /// @param _proof     Serialized proof bytes.
    /// @param _publicInputs Array of public input field elements (as bytes32).
    /// @return True if the proof is valid.
    function verify(bytes calldata _proof, bytes32[] memory _publicInputs) external view returns (bool);
}

interface IRegistry {
    function getCanonicalRollup() external view returns (address);
}

interface IRollup {
    function getInbox() external view returns (IInbox);
    function getOutbox() external view returns (IOutbox);
    function getVersion() external view returns (uint256);
}

interface IInbox {
    function sendL2Message(
        DataStructures.L2Actor memory _recipient,
        bytes32 _content,
        bytes32 _secretHash
    ) external returns (bytes32, uint256);
}

interface IOutbox {
    function consume(
        DataStructures.L2ToL1Msg memory _message,
        uint256 _checkpointNumber,
        uint256 _leafIndex,
        bytes32[] calldata _path
    ) external;
}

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
