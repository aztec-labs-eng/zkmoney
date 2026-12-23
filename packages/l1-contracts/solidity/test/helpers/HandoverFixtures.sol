// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

// Stand-ins for a handover and an operator public key: bytes of the real lengths, derived from a tag. Their
// contents are opaque to L1, so nothing here is valid HPKE.
library HandoverFixtures {
  uint256 internal constant HANDOVER_BYTES = 1714;
  uint256 internal constant PUBLIC_KEY_BYTES = 1665;

  function handover(string memory tag) internal pure returns (bytes memory) {
    return bytesOf(tag, HANDOVER_BYTES);
  }

  function publicKey(string memory tag) internal pure returns (bytes memory) {
    return bytesOf(tag, PUBLIC_KEY_BYTES);
  }

  function bytesOf(string memory tag, uint256 length) internal pure returns (bytes memory out) {
    out = new bytes(length);
    for (uint256 i = 0; i < length; i++) {
      out[i] = keccak256(abi.encode(tag, i / 32))[i % 32];
    }
  }
}
