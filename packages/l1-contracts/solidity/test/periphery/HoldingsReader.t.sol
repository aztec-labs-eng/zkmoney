// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Test} from "forge-std/Test.sol";
import {HoldingsReader} from "@periphery/HoldingsReader.sol";
import {MintableToken} from "@test/mocks/MintableToken.sol";

contract RevertingToken {
  function balanceOf(address) external pure returns (uint256) {
    revert();
  }
}

contract ShortToken {
  function balanceOf(address) external pure returns (uint256) {
    assembly ("memory-safe") {
      mstore(0x00, 0)
      return(0x00, 0x1f)
    }
  }
}

contract HungryToken {
  function balanceOf(address _holder) external pure returns (uint256) {
    bytes32 hash = bytes32(uint256(uint160(_holder)));
    for (uint256 i = 0; i < 1000; ++i) {
      hash = keccak256(abi.encode(hash));
    }
    return uint256(hash);
  }
}

contract HoldingsReaderTest is Test {
  uint256 internal constant NOW = 1_800_000_000;
  address internal constant ALICE = address(uint160(0xA11CE));
  address internal constant BOB = address(uint160(0xB0B));
  address internal constant CAROL = 0xCA401ca401Ca401CA401CA401cA401CA401ca401;

  MintableToken internal dai;
  MintableToken internal usdc;

  function setUp() public {
    vm.warp(NOW);
    dai = new MintableToken("Dai", "DAI", 18);
    usdc = new MintableToken("USD Coin", "USDC", 6);
  }

  function test_answersTheTimeThenEachReadAboveZeroHolderByHolder() public {
    dai.mint(ALICE, 11);
    usdc.mint(CAROL, 22);
    dai.mint(CAROL, type(uint256).max - 11);

    uint256[] memory held = new uint256[](6);
    // Three reads a holder: dai, usdc, then ether.
    (held[0], held[1]) = (0, 11);
    (held[2], held[3]) = (6, type(uint256).max - 11);
    (held[4], held[5]) = (7, 22);

    bytes memory expected = abi.encode(NOW, held, new bytes(2));
    assertEq(read(_tokens(address(dai), address(usdc)), abi.encodePacked(ALICE, BOB, CAROL)), expected);
  }

  function test_readsEtherAfterTheLastToken() public {
    vm.deal(ALICE, 3 ether);
    vm.deal(CAROL, 1);
    dai.mint(BOB, 5);

    uint256[] memory held = new uint256[](6);
    (held[0], held[1]) = (1, 3 ether);
    (held[2], held[3]) = (2, 5);
    (held[4], held[5]) = (5, 1);

    assertEq(read(_tokens(address(dai)), abi.encodePacked(ALICE, BOB, CAROL)), abi.encode(NOW, held, new bytes(1)));
  }

  function test_readsEtherAloneWithNoToken() public {
    vm.deal(BOB, 7);

    uint256[] memory held = new uint256[](2);
    (held[0], held[1]) = (1, 7);

    assertEq(read(new address[](0), abi.encodePacked(ALICE, BOB)), abi.encode(NOW, held, new bytes(1)));
  }

  function test_answersTheTimeWithNoHolder() public {
    assertEq(read(_tokens(address(dai)), ""), abi.encode(NOW, new uint256[](0), new bytes(0)));
  }

  function test_setsTheBitOfEachReadThatFailed() public {
    address[] memory tokens = new address[](4);
    tokens[0] = address(new RevertingToken());
    tokens[1] = address(dai);
    tokens[2] = address(new ShortToken());
    // No code: the call succeeds with no data.
    tokens[3] = address(0xdead);
    dai.mint(BOB, 9);

    uint256[] memory held = new uint256[](2);
    (held[0], held[1]) = (6, 9);

    // Five reads a holder. Reads 0, 2, 3, 5 and 7 fall in the first byte, lowest bit first, and 8 in the second.
    bytes memory failed = hex"ad01";
    assertEq(read(tokens, abi.encodePacked(ALICE, BOB)), abi.encode(NOW, held, failed));
  }

  function test_failsWhenATokenRunsOutOfGas() public {
    address[] memory tokens = _tokens(address(dai), address(new HungryToken()));
    bytes memory holders = abi.encodePacked(ALICE, BOB);
    bytes memory whole = read(tokens, holders);
    (,, bytes memory failed) = abi.decode(whole, (uint256, uint256[], bytes));
    assertEq(failed, new bytes(1));

    uint256 failures = 0;
    uint256 answers = 0;
    for (uint256 gasLimit = 100_000; gasLimit < 1_200_000; gasLimit += 5000) {
      try this.read{gas: gasLimit}(tokens, holders) returns (bytes memory answer) {
        assertEq(answer, whole);
        ++answers;
      } catch {
        ++failures;
      }
    }
    assertGt(failures, 0);
    assertGt(answers, 0);
  }

  /// The answer is what the constructor returns, which a deployment keeps as code.
  function read(address[] memory _tokensToRead, bytes memory _holders) public returns (bytes memory) {
    return address(new HoldingsReader(_tokensToRead, _holders)).code;
  }

  function _tokens(address _token) internal pure returns (address[] memory tokens) {
    tokens = new address[](1);
    tokens[0] = _token;
  }

  function _tokens(address _first, address _second) internal pure returns (address[] memory tokens) {
    tokens = new address[](2);
    (tokens[0], tokens[1]) = (_first, _second);
  }
}
