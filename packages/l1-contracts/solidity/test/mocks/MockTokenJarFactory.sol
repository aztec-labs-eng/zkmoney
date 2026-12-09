// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;
import {IExchangeReleaser} from "@periphery/interfaces/IExchangeReleaser.sol";

contract MockTokenJar {
  address public immutable FACTORY;
  address public owner;
  address public releaser;

  constructor() {
    FACTORY = msg.sender;
  }

  function initialize(address _owner, address _releaser) external {
    require(msg.sender == FACTORY && releaser == address(0), "MockTokenJar: already initialized");
    owner = _owner;
    releaser = _releaser;
  }
}

contract MockTokenJarReleaser is IExchangeReleaser {
  address public immutable owner;
  address public immutable configSetter;
  address public resource;
  address public resourceRecipient;
  uint256 public threshold;
  uint256 public maxReleaseLength;

  constructor(address _resource, address _recipient, uint256 _threshold, address _owner, address _configSetter) {
    resource = _resource;
    resourceRecipient = _recipient;
    threshold = _threshold;
    maxReleaseLength = 20;
    owner = _owner;
    configSetter = _configSetter;
  }

  function setConfig(address _resource, address _recipient, uint256 _threshold, uint256 _maxReleaseLength) external {
    require(msg.sender == configSetter || msg.sender == owner, "MockTokenJarReleaser: not the config setter");
    resource = _resource;
    resourceRecipient = _recipient;
    threshold = _threshold;
    maxReleaseLength = _maxReleaseLength;
  }
}

contract MockTokenJarFactory {
  function deploy(
    address _revenueToken,
    address _revenueRecipient,
    uint256 _threshold,
    address _owner,
    address _configSetter,
    bytes32 _salt
  ) external returns (address jar, address releaser) {
    MockTokenJar created = new MockTokenJar{salt: _jarSalt(msg.sender, _salt)}();
    releaser = address(new MockTokenJarReleaser(_revenueToken, _revenueRecipient, _threshold, _owner, _configSetter));
    created.initialize(_owner, releaser);
    jar = address(created);
  }

  function predictJar(address _caller, bytes32 _salt) external view returns (address) {
    bytes32 initCodeHash = keccak256(type(MockTokenJar).creationCode);
    return address(
      uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), _jarSalt(_caller, _salt), initCodeHash))))
    );
  }

  function _jarSalt(address _caller, bytes32 _salt) internal pure returns (bytes32) {
    return keccak256(abi.encode(_caller, _salt));
  }
}
