// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/**
 * @title IExtendedResolver
 * @notice ENSIP-10 interface for wildcard resolution
 */
interface IExtendedResolver {
  function resolve(bytes memory name, bytes memory data) external view returns (bytes memory);
}

/**
 * @title ObsidionStealthResolver
 * @notice ENSIP-10 wildcard ENS resolver with EIP-3668 CCIP-Read support.
 *
 *         When a wallet resolves `alice.zk.money`, this resolver:
 *         1. Reverts with OffchainLookup, directing the client to an off-chain gateway
 *         2. The gateway generates a fresh stealth deposit address for each query
 *         3. The client calls resolveWithProof() with the gateway's signed response
 *         4. The resolver verifies the ECDSA signature and returns the stealth address
 *
 *         This enables users to receive funds at a static ENS name while each deposit
 *         goes to a unique, unlinkable CREATE2 address.
 */
contract ObsidionStealthResolver is IExtendedResolver {
  using ECDSA for bytes32;

  // ── Errors ──────────────────────────────────────────────────────────────────

  /// @notice EIP-3668 OffchainLookup — signals the client to query the gateway
  error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData);

  error InvalidSignature();
  error ResponseExpired();
  error NotAdmin();

  // ── Events ──────────────────────────────────────────────────────────────────

  event SignerUpdated(address indexed oldSigner, address indexed newSigner);
  event GatewayURLsUpdated(string[] urls);
  event MaxResponseAgeUpdated(uint256 oldAge, uint256 newAge);
  event AdminTransferred(address indexed oldAdmin, address indexed newAdmin);

  // ── State ───────────────────────────────────────────────────────────────────

  address public admin;
  address public signer;
  string[] public gatewayURLs;
  uint256 public maxResponseAge;

  // ── Constructor ─────────────────────────────────────────────────────────────

  /**
   * @param _signer Address whose private key signs gateway responses
   * @param _gatewayURLs CCIP-Read gateway URL templates (use {sender} and {data} placeholders)
   * @param _maxResponseAge Maximum age of a signed response in seconds (e.g. 300 = 5 min)
   */
  constructor(address _signer, string[] memory _gatewayURLs, uint256 _maxResponseAge) {
    require(_signer != address(0), "zero signer");
    require(_gatewayURLs.length > 0, "no gateway URLs");
    require(_maxResponseAge > 0, "zero max age");

    admin = msg.sender;
    signer = _signer;
    gatewayURLs = _gatewayURLs;
    maxResponseAge = _maxResponseAge;
  }

  // ── Modifiers ───────────────────────────────────────────────────────────────

  modifier onlyAdmin() {
    if (msg.sender != admin) revert NotAdmin();
    _;
  }

  // ── ENSIP-10: resolve ───────────────────────────────────────────────────────

  /**
   * @notice ENSIP-10 resolve — always reverts with OffchainLookup to direct client to gateway.
   * @param name DNS-encoded name (e.g. \x05alice\x02zk\x05money\x00)
   * @param data ABI-encoded inner call data (e.g. addr(bytes32) selector + namehash)
   */
  function resolve(bytes calldata name, bytes calldata data) external view override returns (bytes memory) {
    // Encode the original call for the gateway
    bytes memory callData = abi.encode(name, data);

    // extraData carries the original request for verification in resolveWithProof
    bytes memory extraData = callData;

    revert OffchainLookup(address(this), gatewayURLs, callData, this.resolveWithProof.selector, extraData);
  }

  // ── CCIP-Read callback ──────────────────────────────────────────────────────

  /**
   * @notice Callback from CCIP-Read client with the gateway's signed response.
   * @param response ABI-encoded (address depositAddress, uint64 expires, bytes signature)
   * @param extraData The original callData passed through from resolve()
   * @return ABI-encoded address (the stealth deposit address)
   */
  function resolveWithProof(bytes calldata response, bytes calldata extraData) external view returns (bytes memory) {
    // Decode gateway response
    (address depositAddress, uint64 expires, bytes memory sig) = abi.decode(response, (address, uint64, bytes));

    // Check expiry
    if (block.timestamp > expires) revert ResponseExpired();

    // Verify signature: signer signs keccak256(resolver_address || extraData || depositAddress || expires)
    bytes32 messageHash = keccak256(abi.encodePacked(address(this), extraData, depositAddress, expires));
    bytes32 ethSignedHash = _toEthSignedMessageHash(messageHash);

    address recovered = ethSignedHash.recover(sig);
    if (recovered != signer) revert InvalidSignature();

    // Return ABI-encoded address (what ENS expects for addr(bytes32))
    return abi.encode(depositAddress);
  }

  // ── Admin functions ─────────────────────────────────────────────────────────

  function setSigner(address _signer) external onlyAdmin {
    require(_signer != address(0), "zero signer");
    emit SignerUpdated(signer, _signer);
    signer = _signer;
  }

  function setGatewayURLs(string[] memory _urls) external onlyAdmin {
    require(_urls.length > 0, "no gateway URLs");
    gatewayURLs = _urls;
    emit GatewayURLsUpdated(_urls);
  }

  function setMaxResponseAge(uint256 _maxAge) external onlyAdmin {
    require(_maxAge > 0, "zero max age");
    emit MaxResponseAgeUpdated(maxResponseAge, _maxAge);
    maxResponseAge = _maxAge;
  }

  function transferAdmin(address _newAdmin) external onlyAdmin {
    require(_newAdmin != address(0), "zero admin");
    emit AdminTransferred(admin, _newAdmin);
    admin = _newAdmin;
  }

  // ── View helpers ────────────────────────────────────────────────────────────

  function getGatewayURLs() external view returns (string[] memory) {
    return gatewayURLs;
  }

  // ── ERC-165 ─────────────────────────────────────────────────────────────────

  function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
    return
      interfaceId == type(IExtendedResolver).interfaceId || // 0x9061b923
      interfaceId == 0x01ffc9a7; // ERC-165
  }

  // ── Internal ────────────────────────────────────────────────────────────────

  /**
   * @notice Reproduces OpenZeppelin's MessageHashUtils.toEthSignedMessageHash
   */
  function _toEthSignedMessageHash(bytes32 hash) internal pure returns (bytes32 digest) {
    assembly {
      mstore(0x00, "\x19Ethereum Signed Message:\n32")
      mstore(0x1c, hash)
      digest := keccak256(0x00, 0x3c)
    }
  }
}
