// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Minimal L1 version of `EmailRegistry` allowlists.
///
/// This contract intentionally DOES NOT implement user-facing email linking (`add_email`, `change_email`, `remove_email`).
/// It only manages the policy/state needed by the L1 pay-to-email escrow:
/// - admin
/// - allowlist of JWK ids (hashed pubkeys)
/// - allowlist of audience hashes
///
/// Mirrors the relevant parts of:
/// `packages/aztec-contracts/contracts/email_registry/src/main.nr`
contract EmailRegistryL1 {
  address public admin;

  // jwkId (Field in Noir) -> allowed
  mapping(uint256 => bool) public jwksAllowlist;

  // audHash (Field in Noir) -> allowed
  mapping(uint256 => bool) public audAllowlist;

  event AdminTransferred(address indexed oldAdmin, address indexed newAdmin);
  event JwkUpdated(uint256 indexed jwkId, bool allowed);
  event AudUpdated(uint256 indexed audHash, bool allowed);

  modifier onlyAdmin() {
    require(msg.sender == admin, "only admin");
    _;
  }

  constructor(address _admin) {
    require(_admin != address(0), "admin=0");
    admin = _admin;
  }

  /// @notice Transfer admin (optional convenience vs the Noir version).
  function transferAdmin(address newAdmin) external onlyAdmin {
    require(newAdmin != address(0), "admin=0");
    emit AdminTransferred(admin, newAdmin);
    admin = newAdmin;
  }

  // -------------------------- JWK --------------------------

  function addJwk(uint256 jwkId) external onlyAdmin {
    jwksAllowlist[jwkId] = true;
    emit JwkUpdated(jwkId, true);
  }

  function removeJwk(uint256 jwkId) external onlyAdmin {
    jwksAllowlist[jwkId] = false;
    emit JwkUpdated(jwkId, false);
  }

  function isValidJwk(uint256 jwkId) external view returns (bool) {
    return jwksAllowlist[jwkId];
  }

  // -------------------------- AUD --------------------------

  function addAud(uint256 audHash) external onlyAdmin {
    audAllowlist[audHash] = true;
    emit AudUpdated(audHash, true);
  }

  function removeAud(uint256 audHash) external onlyAdmin {
    audAllowlist[audHash] = false;
    emit AudUpdated(audHash, false);
  }

  function isAudAllowed(uint256 audHash) external view returns (bool) {
    return audAllowlist[audHash];
  }

  /// @notice Convenience check matching the Noir `is_aud_and_jwk_id_allowed`.
  /// Reverts with similar reasons to the Noir contract.
  function isAudAndJwkIdAllowed(uint256 jwkId, uint256 audHash) external view returns (bool) {
    require(jwksAllowlist[jwkId], "invalid jwk_id");
    require(audAllowlist[audHash], "invalid aud");
    return true;
  }
}

