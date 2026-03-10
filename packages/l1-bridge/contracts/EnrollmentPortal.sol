// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

// This is a mock enrollment portal for testing purposes.
// With the interface outlined in the attested portal design doc.

contract EnrollmentPortal {
  struct Enrollment {
    bool active;
    uint64 enrolledAt;
    uint64 expiresAt; // 0 = no expiry (v1)
    bytes32 p256PubkeyX;
    bytes32 p256PubkeyY;
    bytes32 tpkMHash;
  }

  mapping(bytes32 userIdHash => Enrollment) public enrollments;
  address public admin;

  event UserEnrolled(bytes32 indexed userIdHash);
  event UserRevoked(bytes32 indexed userIdHash);

  modifier onlyAdmin() {
    require(msg.sender == admin, "only admin");
    _;
  }

  constructor(address _admin) {
    admin = _admin;
  }

  function enrollUser(
    bytes32 userIdHash,
    bytes32 p256PubkeyX,
    bytes32 p256PubkeyY,
    bytes32 tpkMHash,
    bytes calldata /* attestationData */
  ) external onlyAdmin {
    enrollments[userIdHash] = Enrollment({
      active: true,
      enrolledAt: uint64(block.timestamp),
      expiresAt: 0,
      p256PubkeyX: p256PubkeyX,
      p256PubkeyY: p256PubkeyY,
      tpkMHash: tpkMHash
    });

    emit UserEnrolled(userIdHash);
  }

  function revokeUser(bytes32 userIdHash) external onlyAdmin {
    enrollments[userIdHash].active = false;
    emit UserRevoked(userIdHash);
  }

  function isEnrolledUser(bytes32 userIdHash) external view returns (bool) {
    return enrollments[userIdHash].active;
  }

  function getEnrollment(bytes32 userIdHash) external view returns (Enrollment memory) {
    return enrollments[userIdHash];
  }
}
