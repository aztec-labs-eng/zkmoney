// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Illustrative L1 escrow contract for "pay to email" using a Noir proof.
/// This is reference-only: it is not wired into any build/deploy system here.
///
/// Flow:
/// - deposit(): escrows ERC20 tokens against (escrowId, emailHash) and a claim window.
/// - claim(): verifies a Noir proof that proves email ownership and binds to:
///   - escrowId
///   - emailHash
///   - recipient address
///   - jwkId + audHash (for onchain allowlisting)
///   - nullifier (replay protection)
/// - refund(): lets depositor reclaim after expiry if unclaimed.

interface IERC20 {
  function transfer(address to, uint256 amount) external returns (bool);
  function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @dev Noir-generated verifiers typically take `(proof, publicInputs)` or similar.
/// Adjust the interface to match your chosen backend (Groth16/Plonk/etc).
interface IPayToEmailClaimVerifier {
  function verifyProof(bytes calldata proof, uint256[] calldata publicInputs) external view returns (bool);
}

/// @dev Minimal interface to the L1 `EmailRegistry` allowlists.
/// Mirrors the relevant view in your L2 `EmailRegistry` (`is_aud_and_jwk_id_allowed`).
interface IEmailRegistryL1 {
  function isAudAndJwkIdAllowed(uint256 jwkId, uint256 audHash) external view returns (bool);
}

contract PayToEmailL1 {
  struct Escrow {
    address token;
    uint256 amount;
    address sender;
    uint256 emailHash; // consider using a salted commitment in production
    uint64 fromClaimable;
    uint64 untilClaimable;
    bool claimed;
  }

  /// @notice escrowId => escrow state
  mapping(uint256 => Escrow) public escrows;

  /// @notice nullifier => used
  mapping(uint256 => bool) public usedNullifier;

  IPayToEmailClaimVerifier public immutable verifier;
  IEmailRegistryL1 public immutable emailRegistry;

  constructor(IPayToEmailClaimVerifier _verifier, IEmailRegistryL1 _emailRegistry) {
    verifier = _verifier;
    emailRegistry = _emailRegistry;
  }

  /// @notice Deposit tokens into escrow for a given email hash and claim window.
  /// @dev For illustration we accept escrowId as an input. In production you might compute
  ///      escrowId from deposit metadata using keccak256, or use an incrementing nonce.
  function deposit(
    uint256 escrowId,
    address token,
    uint256 amount,
    uint256 emailHash,
    uint64 fromClaimable,
    uint64 untilClaimable
  ) external {
    require(escrows[escrowId].sender == address(0), "escrow exists");
    require(fromClaimable < untilClaimable, "invalid claim window");

    escrows[escrowId] = Escrow({
      token: token,
      amount: amount,
      sender: msg.sender,
      emailHash: emailHash,
      fromClaimable: fromClaimable,
      untilClaimable: untilClaimable,
      claimed: false
    });

    require(IERC20(token).transferFrom(msg.sender, address(this), amount), "transferFrom failed");
  }

  /// @notice Claim an escrow by presenting a Noir proof of email ownership.
  ///
  /// Expected public input layout (must match `circuits/pay_to_email_claim.nr`):
  ///   0. escrow_id
  ///   1. email_hash
  ///   2. recipient_addr (uint160 packed into uint256)
  ///   3. jwk_id
  ///   4. aud_hash
  ///   5. nullifier
  function claim(
    uint256 escrowId,
    address recipient,
    bytes calldata proof,
    uint256[] calldata publicInputs
  ) external {
    Escrow storage e = escrows[escrowId];
    require(e.sender != address(0), "escrow missing");
    require(!e.claimed, "already claimed");

    // Enforce claim window (public on L1).
    require(block.timestamp >= e.fromClaimable, "too early");
    require(block.timestamp <= e.untilClaimable, "too late");

    // Bind escrow + recipient + email to the proof's public inputs.
    require(publicInputs.length == 6, "bad public inputs");
    require(publicInputs[0] == escrowId, "escrowId mismatch");
    require(publicInputs[1] == e.emailHash, "emailHash mismatch");
    require(publicInputs[2] == uint256(uint160(recipient)), "recipient mismatch");

    uint256 jwkId = publicInputs[3];
    uint256 audHash = publicInputs[4];
    uint256 nullifier = publicInputs[5];

    // Enforce issuer policy (allowlisted jwk + aud) via EmailRegistry allowlists.
    // The registry reverts with "invalid jwk_id" / "invalid aud" to mirror the Noir version.
    require(emailRegistry.isAudAndJwkIdAllowed(jwkId, audHash), "issuer not allowed");

    // Replay protection.
    require(!usedNullifier[nullifier], "nullifier used");

    // Verify the Noir proof.
    require(verifier.verifyProof(proof, publicInputs), "invalid proof");

    // Effects then interactions.
    usedNullifier[nullifier] = true;
    e.claimed = true;

    require(IERC20(e.token).transfer(recipient, e.amount), "transfer failed");
  }

  /// @notice Refund back to depositor after expiry, if unclaimed.
  function refund(uint256 escrowId) external {
    Escrow storage e = escrows[escrowId];
    require(e.sender != address(0), "escrow missing");
    require(!e.claimed, "already claimed");
    require(msg.sender == e.sender, "not sender");
    require(block.timestamp > e.untilClaimable, "not expired");

    e.claimed = true;
    require(IERC20(e.token).transfer(e.sender, e.amount), "transfer failed");
  }
}

