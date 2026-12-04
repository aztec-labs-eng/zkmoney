// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {LinkSIPA} from "./LinkSIPA.sol";

contract LinkSIPAFactory {
  error LinkSIPAFactory__ZeroLinkKey();
  error LinkSIPAFactory__ZeroFunder();

  address public immutable IMPLEMENTATION;

  constructor() {
    IMPLEMENTATION = address(new LinkSIPA());
  }

  function predictLinkSIPA(LinkSIPA.Args calldata _args) external view returns (address) {
    return Clones.predictDeterministicAddressWithImmutableArgs(IMPLEMENTATION, _encode(_args), bytes32(0));
  }

  function deployLinkSIPA(LinkSIPA.Args calldata _args) external returns (address) {
    return _deploy(_args);
  }

  function deployAndClaim(LinkSIPA.Args calldata _args, LinkSIPA.Claim calldata _claim, bytes calldata _signature)
    external
    returns (address sipa)
  {
    sipa = _deploy(_args);
    LinkSIPA(sipa).claim(_claim, _signature, msg.sender);
  }

  function deployAndReclaim(LinkSIPA.Args calldata _args, LinkSIPA.Claim calldata _claim, bytes calldata _signature)
    external
    returns (address sipa)
  {
    sipa = _deploy(_args);
    LinkSIPA(sipa).reclaim(_claim, _signature, msg.sender);
  }

  function deployAndRefund(LinkSIPA.Args calldata _args, address _token) external returns (address sipa) {
    sipa = _deploy(_args);
    LinkSIPA(sipa).refund(_token);
  }

  function _deploy(LinkSIPA.Args calldata _args) private returns (address sipa) {
    bytes memory encoded = _encode(_args);
    sipa = Clones.predictDeterministicAddressWithImmutableArgs(IMPLEMENTATION, encoded, bytes32(0));
    if (sipa.code.length == 0) {
      Clones.cloneDeterministicWithImmutableArgs(IMPLEMENTATION, encoded, bytes32(0));
    }
  }

  function _encode(LinkSIPA.Args calldata _args) private pure returns (bytes memory) {
    require(_args.linkKey != address(0), LinkSIPAFactory__ZeroLinkKey());
    require(_args.funder != address(0), LinkSIPAFactory__ZeroFunder());
    return abi.encode(_args);
  }
}
