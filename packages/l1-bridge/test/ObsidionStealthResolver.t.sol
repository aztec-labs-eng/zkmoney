// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Test, console} from "forge-std/Test.sol";
import {ObsidionStealthResolver, IExtendedResolver} from "../contracts/ObsidionStealthResolver.sol";

contract ObsidionStealthResolverTest is Test {
  ObsidionStealthResolver public resolver;

  uint256 internal signerPk = 0xA11CE;
  address internal signerAddr;
  address internal admin;
  address internal notAdmin;

  string[] internal urls;

  function setUp() public {
    signerAddr = vm.addr(signerPk);
    admin = address(this);
    notAdmin = address(0xBAD);

    urls = new string[](1);
    urls[0] = "https://gateway.example.com/{sender}/{data}";

    resolver = new ObsidionStealthResolver(signerAddr, urls, 300);
  }

  // ── Helper: sign a gateway response ─────────────────────────────────────────

  function _signResponse(
    address depositAddress,
    uint64 expires,
    bytes memory extraData,
    uint256 pk
  ) internal view returns (bytes memory) {
    bytes32 messageHash = keccak256(abi.encodePacked(address(resolver), extraData, depositAddress, expires));
    bytes32 ethSignedHash = _toEthSignedMessageHash(messageHash);
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, ethSignedHash);
    return abi.encodePacked(r, s, v);
  }

  function _toEthSignedMessageHash(bytes32 hash) internal pure returns (bytes32 digest) {
    assembly {
      mstore(0x00, "\x19Ethereum Signed Message:\n32")
      mstore(0x1c, hash)
      digest := keccak256(0x00, 0x3c)
    }
  }

  // ── resolve() reverts with OffchainLookup ───────────────────────────────────

  function test_ResolveRevertsWithOffchainLookup() public {
    bytes memory name = hex"05616c696365027a6b056d6f6e657900"; // \x05alice\x02zk\x05money\x00
    bytes memory data = abi.encodeWithSelector(bytes4(0x3b3b57de), bytes32(uint256(0x1234))); // addr(bytes32)

    // We expect OffchainLookup revert
    try resolver.resolve(name, data) returns (bytes memory) {
      revert("should have reverted");
    } catch (bytes memory reason) {
      // Decode selector
      bytes4 selector;
      assembly {
        selector := mload(add(reason, 32))
      }
      // OffchainLookup selector = 0x556f1830
      assertEq(selector, bytes4(0x556f1830), "should revert with OffchainLookup selector");
    }
  }

  // ── resolveWithProof accepts valid signature ────────────────────────────────

  function test_ResolveWithProofAcceptsValidSignature() public {
    address depositAddress = address(0xDEAD);
    uint64 expires = uint64(block.timestamp + 300);

    bytes memory extraData = abi.encode(hex"05616c696365", hex"3b3b57de");
    bytes memory sig = _signResponse(depositAddress, expires, extraData, signerPk);
    bytes memory response = abi.encode(depositAddress, expires, sig);

    bytes memory result = resolver.resolveWithProof(response, extraData);
    address decoded = abi.decode(result, (address));

    assertEq(decoded, depositAddress, "should return correct stealth address");
  }

  // ── resolveWithProof rejects invalid signature ──────────────────────────────

  function test_ResolveWithProofRejectsInvalidSignature() public {
    address depositAddress = address(0xDEAD);
    uint64 expires = uint64(block.timestamp + 300);

    bytes memory extraData = abi.encode(hex"05616c696365", hex"3b3b57de");
    // Sign with a different key
    uint256 wrongPk = 0xB0B;
    bytes memory sig = _signResponse(depositAddress, expires, extraData, wrongPk);
    bytes memory response = abi.encode(depositAddress, expires, sig);

    vm.expectRevert(ObsidionStealthResolver.InvalidSignature.selector);
    resolver.resolveWithProof(response, extraData);
  }

  // ── resolveWithProof rejects expired response ───────────────────────────────

  function test_ResolveWithProofRejectsExpiredResponse() public {
    address depositAddress = address(0xDEAD);
    uint64 expires = uint64(block.timestamp - 1); // already expired

    bytes memory extraData = abi.encode(hex"05616c696365", hex"3b3b57de");
    bytes memory sig = _signResponse(depositAddress, expires, extraData, signerPk);
    bytes memory response = abi.encode(depositAddress, expires, sig);

    vm.expectRevert(ObsidionStealthResolver.ResponseExpired.selector);
    resolver.resolveWithProof(response, extraData);
  }

  // ── resolveWithProof rejects tampered depositAddress ────────────────────────

  function test_ResolveWithProofRejectsTamperedAddress() public {
    address realAddr = address(0xDEAD);
    address fakeAddr = address(0xBEEF);
    uint64 expires = uint64(block.timestamp + 300);

    bytes memory extraData = abi.encode(hex"05616c696365", hex"3b3b57de");
    // Sign for realAddr but encode fakeAddr in response
    bytes memory sig = _signResponse(realAddr, expires, extraData, signerPk);
    bytes memory response = abi.encode(fakeAddr, expires, sig);

    vm.expectRevert(ObsidionStealthResolver.InvalidSignature.selector);
    resolver.resolveWithProof(response, extraData);
  }

  // ── Admin: setSigner ────────────────────────────────────────────────────────

  function test_SetSigner() public {
    address newSigner = address(0x123);
    resolver.setSigner(newSigner);
    assertEq(resolver.signer(), newSigner);
  }

  function test_SetSignerRevertsForNonAdmin() public {
    vm.prank(notAdmin);
    vm.expectRevert(ObsidionStealthResolver.NotAdmin.selector);
    resolver.setSigner(address(0x123));
  }

  // ── Admin: setGatewayURLs ──────────────────────────────────────────────────

  function test_SetGatewayURLs() public {
    string[] memory newUrls = new string[](2);
    newUrls[0] = "https://gw1.example.com/{sender}/{data}";
    newUrls[1] = "https://gw2.example.com/{sender}/{data}";
    resolver.setGatewayURLs(newUrls);

    string[] memory returned = resolver.getGatewayURLs();
    assertEq(returned.length, 2);
    assertEq(returned[0], newUrls[0]);
    assertEq(returned[1], newUrls[1]);
  }

  function test_SetGatewayURLsRevertsForNonAdmin() public {
    string[] memory newUrls = new string[](1);
    newUrls[0] = "https://gw.example.com/{sender}/{data}";
    vm.prank(notAdmin);
    vm.expectRevert(ObsidionStealthResolver.NotAdmin.selector);
    resolver.setGatewayURLs(newUrls);
  }

  // ── Admin: setMaxResponseAge ───────────────────────────────────────────────

  function test_SetMaxResponseAge() public {
    resolver.setMaxResponseAge(600);
    assertEq(resolver.maxResponseAge(), 600);
  }

  function test_SetMaxResponseAgeRevertsForNonAdmin() public {
    vm.prank(notAdmin);
    vm.expectRevert(ObsidionStealthResolver.NotAdmin.selector);
    resolver.setMaxResponseAge(600);
  }

  // ── Admin: transferAdmin ───────────────────────────────────────────────────

  function test_TransferAdmin() public {
    address newAdmin = address(0x999);
    resolver.transferAdmin(newAdmin);
    assertEq(resolver.admin(), newAdmin);

    // Old admin should now fail
    vm.expectRevert(ObsidionStealthResolver.NotAdmin.selector);
    resolver.setSigner(address(0x111));
  }

  function test_TransferAdminRevertsForNonAdmin() public {
    vm.prank(notAdmin);
    vm.expectRevert(ObsidionStealthResolver.NotAdmin.selector);
    resolver.transferAdmin(notAdmin);
  }

  // ── ERC-165 ─────────────────────────────────────────────────────────────────

  function test_SupportsIExtendedResolver() public view {
    // IExtendedResolver interfaceId = 0x9061b923
    assertTrue(resolver.supportsInterface(0x9061b923));
  }

  function test_SupportsERC165() public view {
    assertTrue(resolver.supportsInterface(0x01ffc9a7));
  }

  function test_DoesNotSupportRandomInterface() public view {
    assertFalse(resolver.supportsInterface(0xdeadbeef));
  }

  // ── Constructor validation ─────────────────────────────────────────────────

  function test_ConstructorRejectsZeroSigner() public {
    vm.expectRevert("zero signer");
    new ObsidionStealthResolver(address(0), urls, 300);
  }

  function test_ConstructorRejectsEmptyURLs() public {
    string[] memory empty = new string[](0);
    vm.expectRevert("no gateway URLs");
    new ObsidionStealthResolver(signerAddr, empty, 300);
  }

  function test_ConstructorRejectsZeroMaxAge() public {
    vm.expectRevert("zero max age");
    new ObsidionStealthResolver(signerAddr, urls, 0);
  }
}
