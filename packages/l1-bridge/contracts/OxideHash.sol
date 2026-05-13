// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.27;

/**
 * @title OxideHash
 * @notice Cross-chain content-hash helpers byte-for-byte aligned with oxide.
 *
 * Source of truth (kept in lockstep):
 *   - oxide/yarn-project/tee/src/oxide/content_hash.ts
 *   - oxide/noir-projects/asserted_token_contract/src/content_hash.nr
 *
 * Parity is enforced by `test/OxideHashParity.t.sol` against
 * `test/oxide-parity.vectors.json` (the same fixture used by the TS and Noir
 * parity tests in this repo).
 *
 * The base `sha256ToField` primitive matches `aztec/core/libraries/crypto/Hash.sol`
 * verbatim: a 32-byte big-endian sha256 digest with the leading byte zeroed so
 * the result fits in the BN254 scalar field.
 */
library OxideHash {
    /// 16-byte domain magic for `recipient_hash`. "OXIDE_BRIDGE_V1\0".
    bytes16 internal constant DOMAIN_MAGIC = 0x4f584944455f4252494447455f563100;

    /**
     * @notice sha256 truncated into BN254 scalar field range by zeroing the high byte.
     * @dev Matches Noir's `sha256_to_field` and oxide's `Hash.sha256ToField(bytes)` byte-for-byte.
     */
    function sha256ToField(bytes memory _data) internal pure returns (bytes32) {
        return bytes32(bytes.concat(new bytes(1), bytes31(sha256(_data))));
    }

    /**
     * @notice stealth_tag = sha256ToField(shared_secret(32) || recipient(32)). 64-byte preimage.
     */
    function computeStealthTag(bytes32 sharedSecret, bytes32 recipient) internal pure returns (bytes32) {
        return sha256ToField(abi.encodePacked(sharedSecret, recipient));
    }

    /**
     * @notice recipient_hash = sha256ToField(
     *           DOMAIN_MAGIC(16) || chainId(32) || portal(32) || stealth_tag(32)
     *         ). 112-byte preimage.
     *
     * `chainId` and `portal` are 32-byte field-aligned -- portal is left-padded to 32 bytes
     * (the 20 address bytes occupy the low 20 bytes), matching Solidity's ABI encoding of
     * `address` into a 32-byte slot.
     */
    function computeStealthRecipientHash(bytes32 sharedSecret, bytes32 recipient, address portal, uint256 chainId)
        internal
        pure
        returns (bytes32)
    {
        bytes32 stealthTag = computeStealthTag(sharedSecret, recipient);
        return sha256ToField(abi.encodePacked(DOMAIN_MAGIC, chainId, uint256(uint160(portal)), stealthTag));
    }

    /**
     * @notice claim_content_hash = sha256ToField(
     *           selector("claim(bytes32,uint256)") || recipientHash(32) || amount(32)
     *         ). 68-byte preimage.
     */
    function computeClaimContentHash(bytes32 recipientHash, uint256 amount) internal pure returns (bytes32) {
        return sha256ToField(abi.encodeWithSignature("claim(bytes32,uint256)", recipientHash, amount));
    }

    /**
     * @notice withdraw_content_hash = sha256ToField(
     *           selector("withdraw(address,uint256)") || l1Recipient(32) || amount(32)
     *         ). 68-byte preimage. NO trailing caller_on_l1 block.
     */
    function computeWithdrawContentHash(address l1Recipient, uint256 amount) internal pure returns (bytes32) {
        return sha256ToField(abi.encodeWithSignature("withdraw(address,uint256)", l1Recipient, amount));
    }

    /**
     * @notice register_signer_content_hash = sha256ToField(
     *           selector("register_signer(address,bytes32,bytes32)") || tee(32) || pubKeyX(32) || pubKeyY(32)
     *         ). 100-byte preimage.
     */
    function computeRegisterSignerContentHash(address tee, bytes32 pubKeyX, bytes32 pubKeyY)
        internal
        pure
        returns (bytes32)
    {
        return sha256ToField(
            abi.encodeWithSignature("register_signer(address,bytes32,bytes32)", tee, pubKeyX, pubKeyY)
        );
    }
}
