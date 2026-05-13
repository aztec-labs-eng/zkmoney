// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {IObsidionTokenPortal} from "./interfaces/IObsidionTokenPortal.sol";
import {OxideHash} from "./OxideHash.sol";

/**
 * @title ObsidionTokenPortal
 * @notice L1 portal for bridging ERC20 tokens to Aztec L2 with recipientHash authorization
 * @dev This portal differs from Aztec's standard TokenPortal:
 *      - Uses NO_SECRET design with dual-layer protection
 *      - recipientHash = sha256ToField(DOMAIN_MAGIC || chainId(32) || portal(32) || stealth_tag(32))
 *        (oxide-aligned 112-byte preimage; see ./OxideHash.sol)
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
 *
 * Registry-based auto-pause & admin override:
 *   The registry is the source of truth for the canonical rollup. On every deposit/withdraw
 *   call the portal checks whether its cached rollup address still matches
 *   registry.getCanonicalRollup(). If they diverge the portal **auto-pauses** — blocking
 *   all deposit and withdraw operations.
 *
 *   Two recovery paths:
 *     1. unpauseAndConfigureNewRollupAddresses(l2Bridge) — accept the new rollup (legitimate migration)
 *     2. unpause() — reject the new rollup, stick with the old one (governance capture defense)
 *
 *   When the admin calls unpause() (without reconfigure), `adminOverride` is set to true.
 *   This disables both auto-pause in deposit/withdraw and the permissionless pause(),
 *   preventing a griefing loop where anyone re-pauses immediately after admin unpauses.
 *   The override is cleared when admin calls unpauseAndConfigureNewRollupAddresses() (accepting a new rollup).
 */
contract ObsidionTokenPortal is IObsidionTokenPortal {
  using SafeERC20 for IERC20;

  // ============ Events ============

  /// @notice Phase C: emitted on every successful L1 -> L2 deposit message.
  /// @dev Topic and shape match oxide's `TEEPortal.Deposit`.
  event Deposit(bytes32 indexed recipientHash, uint256 amount, bytes32 key, uint256 index);

  event WithdrawFromAztec(address indexed recipient, uint256 amount);
  event Paused(address indexed triggeredBy, address canonicalRollup, address cachedRollup);
  event Unpaused(address indexed admin, bytes32 l2Bridge, uint256 rollupVersion);
  event UnpausedWithOverride(address indexed admin);
  event AdminTransferred(address indexed previousAdmin, address indexed newAdmin);

  // ============ Constants ============

  /// @notice Constant secret hash: poseidon2Hash([Fr.ZERO], DomainSeparator.SECRET_HASH)
  /// @dev This is publicly known - security comes from contentHash + L2 contract binding
  bytes32 public constant CONSTANT_SECRET_HASH =
    bytes32(0x1f8eff65d91ed781c2e7a28a2ff99b7f7506b7293121b5ffcf3cd339c84d2250);

  // ============ State ============

  /// @notice The Aztec registry contract
  IRegistry public registry;

  /// @notice The underlying ERC20 token
  IERC20 public override underlying;

  /// @notice The L2 bridge contract address
  bytes32 public override l2Bridge;

  /// @notice Cached rollup address
  IRollup public rollup;

  /// @notice Cached outbox address
  IOutbox public outbox;

  /// @notice Cached inbox address
  IInbox public inbox;

  /// @notice Cached rollup version
  uint256 public rollupVersion;

  /// @notice Whether the portal has been initialized
  bool public initialized;

  /// @notice Whether the portal is paused (auto-paused on registry mismatch)
  bool public paused;

  /// @notice Admin address (can unpause and configure)
  address public admin;

  /// @notice Admin override flag — when true, the portal ignores registry mismatches.
  /// @dev Set by unpause() when admin chooses to stick with the current (old) rollup
  ///      despite the registry pointing elsewhere (e.g., governance capture scenario).
  ///      While active:
  ///        - _autoPauseIfRegistryMismatch() is a no-op (won't re-pause)
  ///        - permissionless pause() reverts (prevents griefing loop)
  ///      Cleared by unpauseAndConfigureNewRollupAddresses() when admin accepts a new rollup.
  bool public adminOverride;

  // ============ Errors ============

  error AlreadyInitialized();
  error NotInitialized();
  error NotAdmin();
  error RegistryInSync();
  error AdminOverrideActive();

  // ============ Modifiers ============

  modifier onlyAdmin() {
    if (msg.sender != admin) revert NotAdmin();
    _;
  }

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
   * @param _admin The admin address (can unpause and reconfigure)
   */
  function initialize(
    address _registry,
    address _underlying,
    bytes32 _l2Bridge,
    address _admin
  ) external {
    if (initialized) revert AlreadyInitialized();

    registry = IRegistry(_registry);
    underlying = IERC20(_underlying);
    l2Bridge = _l2Bridge;
    admin = _admin;
    initialized = true;

    // Cache rollup addresses from registry
    _refreshRollupAddresses();
  }

  // ============ Admin Functions ============

  /**
   * @notice Transfer admin to a new address
   * @param _newAdmin The new admin address
   */
  function transferAdmin(address _newAdmin) external onlyAdmin {
    emit AdminTransferred(admin, _newAdmin);
    admin = _newAdmin;
  }

  /**
   * @notice Unpause the portal WITHOUT updating rollup addresses or l2Bridge.
   * @dev Governance capture defense: if a malicious rollup is registered, admin can
   *      call this to resume deposit/withdraw on the **old** (still-cached) rollup.
   *      This veto option is added, inspired by "Portal Type 2: Internal Governance" in Amin's presentation.
   *
   *      Sets `adminOverride = true` which:
   *        - Disables auto-pause in deposit/withdraw (otherwise the registry mismatch
   *          would immediately re-pause the portal on the next call).
   *        - Blocks the permissionless pause() (otherwise anyone could re-pause in a
   *          griefing loop right after admin unpauses).
   *
   *      Since no state is updated (rollup, inbox, outbox, rollupVersion, l2Bridge all
   *      remain unchanged), deposit/withdraw resume exactly as they were before the pause
   *      — targeting the old, legitimate rollup infrastructure.
   *
   *      To later accept a new rollup, admin should call unpauseAndConfigureNewRollupAddresses() which
   *      clears the override and refreshes everything from the registry.
   */
  function unpause() external onlyAdmin {
    paused = false;
    adminOverride = true;

    emit UnpausedWithOverride(msg.sender);
  }

  /**
   * @notice Unpause the portal and atomically reconfigure for the current canonical rollup.
   * @dev Legitimate migration path: reads the canonical rollup from registry, refreshes
   *      rollup/inbox/outbox/rollupVersion, sets the new l2Bridge, and clears adminOverride.
   *      After this call the portal is unpaused and fully aligned with the registry.
   * @param _newL2Bridge The L2 bridge contract address on the new rollup
   */
  function unpauseAndConfigureNewRollupAddresses(bytes32 _newL2Bridge) external onlyAdmin {
    _refreshRollupAddresses();
    l2Bridge = _newL2Bridge;
    paused = false;
    adminOverride = false;

    emit Unpaused(msg.sender, _newL2Bridge, rollupVersion);
  }

  // ============ Permissionless Pause ============

  /**
   * @notice Pause the portal if the registry's canonical rollup no longer matches the cached one
   * @dev Callable by anyone. Reverts if:
   *      - Registry is still in sync with cached rollup (RegistryInSync)
   *      - Admin override is active (AdminOverrideActive) — admin has explicitly chosen to
   *        stick with the old rollup, so permissionless pause is blocked.
   */
  function pause() external {
    if (!initialized) revert NotInitialized();
    if (adminOverride) revert AdminOverrideActive();

    address canonical = address(registry.getCanonicalRollup());
    if (canonical == address(rollup)) revert RegistryInSync();

    paused = true;
    emit Paused(msg.sender, canonical, address(rollup));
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
   *      Auto-pause: if the canonical rollup in the registry no longer matches the cached
   *      rollup (and adminOverride is not active), the portal pauses itself and returns
   *      early (no-op). The pause state write persists because we return instead of reverting.
   *
   *      Phase C: signature matches oxide `deposit(bytes32,uint256,bytes)`. The
   *      `_predicateAuth` trailing bytes argument is the §5 IPredicate gate seam —
   *      ignored today; a future Predicate adoption fills it in without re-shape.
   *
   * @param recipientHash Hash of (DOMAIN || chainId || portal || stealth_tag)
   * @param amount Amount of tokens to deposit
   * @param _predicateAuth Reserved for IPredicate.verify() — pass empty bytes today.
   * @return key The message key
   * @return index The message leaf index
   */
  function deposit(
    bytes32 recipientHash,
    uint256 amount,
    bytes calldata _predicateAuth
  ) external override returns (bytes32 key, uint256 index) {
    if (!initialized) revert NotInitialized();
    if (_autoPauseIfRegistryMismatch()) return (bytes32(0), 0);

    // §5: IPredicate gate is a pass-through during this refactor. Argument is
    // accepted on the wire so a future Predicate adoption is mechanical.
    _predicateAuth; // explicitly unused

    // Phase A.2: route through the oxide-aligned hash library. Layout
    // byte-for-byte with oxide's `claim(bytes32,uint256)` content hash.
    bytes32 contentHash = OxideHash.computeClaimContentHash(recipientHash, amount);

    // Hold the tokens in the portal
    underlying.safeTransferFrom(msg.sender, address(this), amount);

    // Send L1→L2 message with constant secret hash (NO_SECRET design)
    (key, index) = inbox.sendL2Message(
      DataStructures.L2Actor({actor: l2Bridge, version: rollupVersion}),
      contentHash,
      CONSTANT_SECRET_HASH
    );

    emit Deposit(recipientHash, amount, key, index);
  }

  /**
   * @notice Withdraw tokens from the portal to any L1 address
   * @dev Consumes an L2→L1 message emitted by the designated L2 bridge.
   *      The relayer (or anyone) can execute this as long as they provide the correct outbox proof.
   *
   *      Auto-pause: if the canonical rollup in the registry no longer matches the cached
   *      rollup (and adminOverride is not active), the portal pauses itself and returns
   *      early (no-op). The pause state write persists because we return instead of reverting.
   *
   *      Phase C: `bool withCaller` is removed (oxide's portal is permissionless and
   *      the L2 emit no longer carries a caller binding — already enforced in the
   *      content hash since Phase A). The trailing `_teeSignature` bytes argument is
   *      the §8.4 TEE-attestation seam — accepted but ignored today; the relayer
   *      passes empty bytes. When the TEE infrastructure is stood up, only the
   *      relayer's data source for that field changes.
   *
   * @param recipient The L1 recipient address to receive withdrawn tokens
   * @param amount The amount to withdraw
   * @param checkpointNumber The L2 checkpoint number containing the message
   * @param leafIndex The message leaf index in the outbox tree
   * @param path The merkle proof path for the message
   * @param _teeSignature Reserved for TEE attestation — pass empty bytes today.
   */
  function withdraw(
    address recipient,
    uint256 amount,
    uint256 checkpointNumber,
    uint256 leafIndex,
    bytes32[] calldata path,
    bytes calldata _teeSignature
  ) external {
    if (!initialized) revert NotInitialized();
    if (_autoPauseIfRegistryMismatch()) return;

    // §8.4: TEE-attestation seam. Argument is plumbed end-to-end so a future
    // TEE-signed bytes source can fill it in without re-shaping callers.
    _teeSignature; // explicitly unused

    DataStructures.L2ToL1Msg memory message = DataStructures.L2ToL1Msg({
      sender: DataStructures.L2Actor({actor: l2Bridge, version: rollupVersion}),
      recipient: DataStructures.L1Actor({actor: address(this), chainId: block.chainid}),
      content: OxideHash.computeWithdrawContentHash(recipient, amount)
    });

    outbox.consume(message, checkpointNumber, leafIndex, path);

    underlying.safeTransfer(recipient, amount);
    emit WithdrawFromAztec(recipient, amount);
  }

  // ============ Internal Functions ============

  /**
   * @notice Check registry for canonical rollup mismatch and auto-pause if detected.
   * @dev Called at the start of deposit/withdraw.
   *
   *      Logic:
   *        1. Already paused → return true (skip everything, caller returns early)
   *        2. adminOverride is active → return false (admin chose to ignore registry mismatch,
   *           continue with the old cached rollup)
   *        3. Registry canonical rollup != cached rollup → set paused = true, emit event,
   *           return true (caller returns early so the state write persists)
   *        4. Registry in sync → return false (proceed normally)
   *
   *      Returns true if the portal is paused and the caller should return early.
   */
  function _autoPauseIfRegistryMismatch() internal returns (bool) {
    if (paused) return true;
    if (adminOverride) return false;

    address canonical = address(registry.getCanonicalRollup());
    if (canonical != address(rollup)) {
      paused = true;
      emit Paused(msg.sender, canonical, address(rollup));
      return true;
    }

    return false;
  }

  /**
   * @notice Refresh cached rollup addresses from registry
   */
  function _refreshRollupAddresses() internal {
    rollup = IRollup(address(registry.getCanonicalRollup()));
    outbox = rollup.getOutbox();
    inbox = rollup.getInbox();
    rollupVersion = rollup.getVersion();
  }
}

// ============ Interfaces ============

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
