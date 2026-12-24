// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Vm} from "forge-std/Vm.sol";
import {console2} from "forge-std/console2.sol";
import {IFeeJuicePortal} from "@aztec/core/interfaces/IFeeJuicePortal.sol";
import {SubmitEpochRootProofArgs} from "@aztec/core/interfaces/IRollup.sol";
import {IInbox} from "@aztec/core/interfaces/messagebridge/IInbox.sol";
import {IOutbox} from "@aztec/core/interfaces/messagebridge/IOutbox.sol";
import {EthPerFeeAssetE12} from "@aztec/core/libraries/compressed-data/fees/FeeConfig.sol";
import {ChainTips} from "@aztec/core/libraries/compressed-data/Tips.sol";
import {Hash} from "@aztec/core/libraries/crypto/Hash.sol";
import {DataStructures} from "@aztec/core/libraries/DataStructures.sol";
import {Epoch} from "@aztec/core/libraries/TimeLib.sol";
import {TestERC20} from "@aztec/mock/TestERC20.sol";
import {Claim, OutboxWitness, RelayCall, RelayLib, RelayRequest} from "@aztec-relay/core/RelayLib.sol";
import {IERC20} from "@oz/token/ERC20/IERC20.sol";
import {Math} from "@oz/utils/math/Math.sol";
import {IRelayVault} from "@periphery/interfaces/IRelayVault.sol";
import {OxidePortalBase} from "@test/core/OxidePortalBase.t.sol";
import {MockRollup} from "@test/fixtures/MockRollup.sol";

interface IRelayExecutor {
  event CallExecuted(bytes32 indexed requestId, uint256 callGas);

  function execute(RelayCall calldata _call) external returns (uint256 callGas);
  function receipts(bytes32 _requestId) external view returns (address relayer, uint96 gasPayment);
}

/// The vault as a relayer calls it, on top of what the periphery calls.
interface IRelayVaultClaims is IRelayVault {
  function claim(Claim[] calldata _claims) external returns (uint256 total);
}

interface IProofTimestamper {
  function submitEpochRootProof(SubmitEpochRootProofArgs calldata _args) external;
}

/// The mock rollup, plus the calls the relay contracts make to a rollup.
contract RelayRollup is MockRollup {
  /// The gas of the real rollup's price read, as aztec-relay's own gas test stages it.
  uint256 internal constant GET_ETH_PER_FEE_ASSET_GAS = 11_100;

  function getEthPerFeeAsset() external view returns (EthPerFeeAssetE12) {
    uint256 start = gasleft();
    while (start - gasleft() < GET_ETH_PER_FEE_ASSET_GAS) {}
    return EthPerFeeAssetE12.wrap(1e12);
  }

  function getTips() external view returns (ChainTips memory) {
    return ChainTips({pending: pendingCheckpointNumber, proven: provenCheckpointNumber});
  }

  /// Proves the range and publishes its out hash, as an epoch proof does.
  function submitEpochRootProof(SubmitEpochRootProofArgs calldata _args) external {
    _proveRange(_args.start, _args.end, _args.args.proverId);
    outbox.insert(Epoch.wrap(epochs[_args.start]), _args.end - _args.start + 1, _args.args.outHash);
  }
}

/// Calls `RelayLib`, whose functions take calldata.
contract RelayLibCalls {
  function requestId(RelayRequest calldata _request) external pure returns (bytes32) {
    return RelayLib.requestId(_request);
  }

  function argsHash(bytes calldata _args) external pure returns (bytes32) {
    return RelayLib.argsHash(_args);
  }

  function paidGas(RelayRequest calldata _request, uint256 _callGas) external pure returns (uint256) {
    return RelayLib.paidGas(_request, _callGas);
  }
}

/// The L1 call of a relay request.
struct RelaySpec {
  address target;
  bytes4 selector;
  bytes args;
  /// The Outbox leaf of the request's precondition, and the words the relayer appends to its path. Zero for none.
  bytes32 preconditionLeaf;
  bytes32[] finalization;
  /// Gas the call burns in production on top of this run, such as a proof verifier that the fixture mocks.
  uint256 unstagedGas;
}

struct RelayRun {
  uint256 callGas;
  uint256 txGas;
}

struct FlowGas {
  uint256 callGas;
  uint256 minGasLimit;
  uint256 executeTxGas;
  uint256 paidGas;
  uint256 claimGas;
}

/// Runs relay requests through aztec-relay's deployed bytecode, Aztec's Inbox and Outbox, and a rollup that proves on
/// demand.
abstract contract RelayHarness is OxidePortalBase {
  string internal constant RELAY_ARTIFACTS = "../../../vendor/aztec-relay/dist/l1_contracts/artifacts/";
  /// Aztec's build of the Inbox and the Outbox: the bytecode its tooling deploys.
  string internal constant AZTEC_ARTIFACTS = "../node_modules/@aztec-foundation/l1-artifacts/l1-contracts/out/";

  /// Siblings of the deepest Outbox proof the gas tests stage: 5 of the epoch's checkpoints, and 15 of a checkpoint
  /// of 72 blocks of 32 transactions of 8 messages each.
  uint256 internal constant DEEPEST_OUTBOX_PATH = 20;
  /// What the wallet's relay tip pays a claim for, and what a latency tip adds to it.
  uint256 internal constant CLAIM_GAS = 120_000;
  uint256 internal constant LATENCY_TIP_CLAIM_GAS = 100_000;
  /// What a claim alone in its transaction costs over `CLAIM_GAS`, at the deepest Outbox path.
  uint256 internal constant LONE_CLAIM_EXCESS_GAS = 10_000;
  /// No relay runs above the transaction gas cap, so the search for a minimum starts under it.
  uint64 internal constant SEARCH_CEILING = 16_000_000;

  bytes32 internal constant RELAY_APP = bytes32(uint256(keccak256("relay.app")) >> 8);
  bytes32 internal constant RELAY_LEDGER = bytes32(uint256(keccak256("relay.ledger")) >> 8);
  uint128 internal constant MAX_AZTEC_PER_GAS = 3e14;
  uint128 internal constant MAX_PRIORITY_AZTEC_PER_GAS = 1e13;
  uint128 internal constant RELAY_TIP = 2.4e18;
  uint256 internal constant VAULT_FUNDING = 1e24;

  address internal relaySender = makeAddr("relaySender");
  address internal relayProver = makeAddr("relayProver");

  IERC20 internal feeAsset;
  IRelayExecutor internal relayExecutor;
  IProofTimestamper internal proofTimestamper;
  IRelayVaultClaims internal relayVault;
  address internal oxideWithdrawer;
  RelayLibCalls internal relayLib;

  uint256 internal relaySalt;
  uint256 internal relayEpoch = 1000;
  /// Siblings of the Outbox proofs the next `_proveLeaves` returns.
  uint256 internal outboxPathDepth = DEEPEST_OUTBOX_PATH;
  /// The latency tip of the next requests, due to the prover of a proof that lands within the hour.
  uint128 internal relayLatencyTip;
  /// The app of the next requests.
  bytes32 internal relayApp = RELAY_APP;

  function _setupOutbox() internal virtual override {
    rollup = new RelayRollup();
    feeAsset = _deployFeeAsset();
    rollup.setFeeAsset(feeAsset);
    wiredOutbox = IOutbox(_deployArtifact(AZTEC_ARTIFACTS, "Outbox", abi.encode(rollup, ROLLUP_VERSION)));
  }

  function _deployFeeAsset() internal virtual returns (IERC20) {
    return IERC20(address(new TestERC20("Aztec", "AZTEC", address(this))));
  }

  function _wireRealInbox() internal {
    wiredInbox = IInbox(_deployArtifact(AZTEC_ARTIFACTS, "Inbox", abi.encode(rollup, feeAsset, ROLLUP_VERSION, 512)));
    rollup.setFeeAssetPortal(IFeeJuicePortal(wiredInbox.getFeeAssetPortal()));
  }

  /// Deploys the relay contracts from aztec-relay's build, at one fee-asset wei per gas, with one request claimed:
  /// the Inbox has a bucket, and the app's remainder and the relayer's fee-asset balance are nonzero.
  function _deployRelay() internal {
    relayLib = new RelayLibCalls();
    relayExecutor = IRelayExecutor(_deployArtifact(RELAY_ARTIFACTS, "RelayExecutor", abi.encode(rollup)));
    proofTimestamper = IProofTimestamper(_deployArtifact(RELAY_ARTIFACTS, "ProofTimestamper", abi.encode(rollup)));
    relayVault = IRelayVaultClaims(
      _deployArtifact(RELAY_ARTIFACTS, "RelayVault", abi.encode(relayExecutor, proofTimestamper, RELAY_LEDGER))
    );
    oxideWithdrawer = _deployArtifact(RELAY_ARTIFACTS, "OxideWithdrawer", "");

    vm.fee(1);
    vm.txGasPrice(1);
    vm.deal(relaySender, 1 ether);

    deal(address(feeAsset), address(this), VAULT_FUNDING);
    feeAsset.approve(address(relayVault), VAULT_FUNDING);
    relayVault.deposit(RELAY_APP, VAULT_FUNDING);

    RelayCall memory warmUp =
      _relayCall(_spec(address(relayLib), abi.encodeCall(RelayLibCalls.argsHash, (""))), 100_000);
    _execute(warmUp);
    _claim(_claimsOf(warmUp.request, _proveLeaves(_leaves(_requestLeaf(warmUp.request)))[0]));
  }

  /// Deploys the creation bytecode of the forge artifact `_name` under `_artifacts`.
  function _deployArtifact(string memory _artifacts, string memory _name, bytes memory _constructorArgs)
    internal
    returns (address deployed)
  {
    string memory artifact = vm.readFile(string.concat(_artifacts, _name, ".sol/", _name, ".json"));
    bytes memory initCode = bytes.concat(vm.parseJsonBytes(artifact, ".bytecode.object"), _constructorArgs);
    assembly ("memory-safe") {
      deployed := create(0, add(initCode, 0x20), mload(initCode))
    }
    require(deployed != address(0), string.concat(_name, " did not deploy"));
  }

  /// The relay call of `_callData` on `_target`.
  function _spec(address _target, bytes memory _callData) internal pure returns (RelaySpec memory spec) {
    spec.target = _target;
    spec.selector = bytes4(_callData);
    spec.args = new bytes(_callData.length - 4);
    for (uint256 i = 0; i < spec.args.length; i++) {
      spec.args[i] = _callData[i + 4];
    }
  }

  function _relayCall(RelaySpec memory _relaySpec, uint64 _gasLimit) internal returns (RelayCall memory call) {
    call.args = _relaySpec.args;
    call.request = RelayRequest({
      app: relayApp,
      target: _relaySpec.target,
      selector: uint32(_relaySpec.selector),
      argsHash: relayLib.argsHash(_relaySpec.args),
      argsLen: uint32(_relaySpec.args.length),
      hasPrecondition: _relaySpec.preconditionLeaf != bytes32(0),
      gasLimit: _gasLimit,
      maxAztecPerGas: MAX_AZTEC_PER_GAS,
      maxPriorityAztecPerGas: MAX_PRIORITY_AZTEC_PER_GAS,
      relayTip: RELAY_TIP,
      deadline: uint64(block.timestamp + 1 hours),
      latencyTip: relayLatencyTip,
      latencyDeadline: relayLatencyTip == 0 ? 0 : uint64(block.timestamp + 1 hours),
      salt: bytes32(uint256(keccak256(abi.encode("relay.salt", relaySalt++))) >> 8)
    });
  }

  /// Whether the last relay did what the flow is for. A target that swallows a failed inner call needs this.
  function _relayHeld() internal view virtual returns (bool) {
    return true;
  }

  /// Sends the call as the relayer's transaction. False when it reverts or leaves the flow undone.
  function _send(RelayCall memory _call) internal returns (bool ok, uint256 txGas) {
    vm.prank(relaySender, relaySender);
    (ok,) = address(relayExecutor).call(abi.encodeCall(IRelayExecutor.execute, (_call)));
    txGas = _lastTxGas();
    ok = ok && _relayHeld();
  }

  /// The gas the last call cost as a transaction, after refunds.
  function _lastTxGas() internal view returns (uint256) {
    Vm.Gas memory used = vm.lastCallGas();
    return used.gasTotalUsed - Math.min(uint256(uint64(used.gasRefunded)), used.gasTotalUsed / 5);
  }

  /// Executes the call, whose receipt must name the relayer and hold the gas `RelayLib.paidGas` gives.
  function _execute(RelayCall memory _call) internal returns (RelayRun memory run) {
    bytes32 id = relayLib.requestId(_call.request);
    vm.recordLogs();
    bool ok;
    (ok, run.txGas) = _send(_call);
    assertTrue(ok, "the relay failed");
    run.callGas = _callGasOf(id, vm.getRecordedLogs());
    (address receiptRelayer, uint96 gasPayment) = relayExecutor.receipts(id);
    assertEq(receiptRelayer, relaySender, "the receipt names the relayer");
    assertEq(
      gasPayment,
      relayLib.paidGas(_call.request, run.callGas),
      "at one fee-asset wei per gas the receipt holds the paid gas"
    );
  }

  function _callGasOf(bytes32 _id, Vm.Log[] memory _logs) internal view returns (uint256) {
    for (uint256 i = 0; i < _logs.length; i++) {
      Vm.Log memory log = _logs[i];
      if (
        log.emitter == address(relayExecutor) && log.topics[0] == IRelayExecutor.CallExecuted.selector
          && log.topics[1] == _id
      ) {
        return abi.decode(log.data, (uint256));
      }
    }
    revert("the executor did not log the call");
  }

  /// The smallest gas limit the request succeeds with, by bisection over a snapshot of the staged state.
  function _minGasLimit(RelayCall memory _call) internal returns (uint64 min) {
    uint64 limit = _call.request.gasLimit;
    uint256 snapshot = vm.snapshotState();
    uint64 fails = 0;
    min = SEARCH_CEILING;
    while (min - fails > 1) {
      uint64 mid = fails + (min - fails) / 2;
      _call.request.gasLimit = mid;
      (bool ok,) = _send(_call);
      vm.revertToState(snapshot);
      if (ok) {
        min = mid;
      } else {
        fails = mid;
      }
    }
    vm.deleteStateSnapshot(snapshot);
    _call.request.gasLimit = limit;
    require(min < SEARCH_CEILING, "the relay fails at every gas limit");
  }

  /// The Outbox leaf of the request's message to the vault.
  function _requestLeaf(RelayRequest memory _request) internal view returns (bytes32) {
    return Hash.sha256ToField(
      DataStructures.L2ToL1Msg({
        sender: DataStructures.L2Actor({actor: RELAY_LEDGER, version: ROLLUP_VERSION}),
        recipient: DataStructures.L1Actor({actor: address(relayVault), chainId: block.chainid}),
        content: relayLib.requestId(_request)
      })
    );
  }

  function _leaves(bytes32 _leaf) internal pure returns (bytes32[] memory leaves) {
    leaves = new bytes32[](1);
    leaves[0] = _leaf;
  }

  function _claimsOf(RelayRequest memory _request, OutboxWitness memory _witness)
    internal
    pure
    returns (Claim[] memory claims)
  {
    claims = new Claim[](1);
    claims[0] = Claim({request: _request, outbox: _witness});
  }

  /// Proves `_leafList` as the first leaves of a new epoch's Outbox tree and returns each one's witness.
  function _proveLeaves(bytes32[] memory _leafList) internal returns (OutboxWitness[] memory witnesses) {
    uint256 height = 1;
    while ((1 << height) < _leafList.length) {
      height++;
    }
    bytes32[][] memory levels = new bytes32[][](height + 1);
    levels[0] = new bytes32[](1 << height);
    for (uint256 i = 0; i < levels[0].length; i++) {
      levels[0][i] = i < _leafList.length ? _leafList[i] : keccak256(abi.encode("leaf", i));
    }
    for (uint256 h = 1; h <= height; h++) {
      levels[h] = new bytes32[](levels[h - 1].length / 2);
      for (uint256 i = 0; i < levels[h].length; i++) {
        levels[h][i] = Hash.sha256ToField(bytes.concat(levels[h - 1][2 * i], levels[h - 1][2 * i + 1]));
      }
    }
    bytes32 root = levels[height][0];
    bytes32[] memory upper = new bytes32[](outboxPathDepth - height);
    for (uint256 i = 0; i < upper.length; i++) {
      upper[i] = keccak256(abi.encode("sibling", height + i));
      root = Hash.sha256ToField(bytes.concat(root, upper[i]));
    }

    Epoch epoch = _proveRoot(root);
    witnesses = new OutboxWitness[](_leafList.length);
    for (uint256 i = 0; i < witnesses.length; i++) {
      bytes32[] memory path = new bytes32[](outboxPathDepth);
      for (uint256 h = 0; h < height; h++) {
        path[h] = levels[h][(i >> h) ^ 1];
      }
      for (uint256 j = 0; j < upper.length; j++) {
        path[height + j] = upper[j];
      }
      witnesses[i] = OutboxWitness({epoch: epoch, numCheckpointsInEpoch: 1, leafIndex: i, path: path});
    }
  }

  /// The checkpoint the next proof covers, and its archive root.
  function _nextCheckpoint() internal view returns (uint256 checkpoint, bytes32 archive) {
    checkpoint = rollup.getProvenCheckpointNumber() + 1;
    archive = keccak256(abi.encode("archive", checkpoint));
  }

  /// A one-checkpoint epoch whose proof the prover sends through the timestamper.
  function _proveRoot(bytes32 _root) internal returns (Epoch epoch) {
    (uint256 checkpoint, bytes32 archive) = _nextCheckpoint();
    epoch = Epoch.wrap(relayEpoch++);
    rollup.setCheckpoint(checkpoint, archive, Epoch.unwrap(epoch));
    SubmitEpochRootProofArgs memory proof;
    proof.start = checkpoint;
    proof.end = checkpoint;
    proof.args.outHash = _root;
    proof.args.proverId = relayProver;
    vm.prank(relayProver);
    proofTimestamper.submitEpochRootProof(proof);
  }

  function _claim(Claim[] memory _claims) internal returns (uint256 txGas) {
    vm.prank(relaySender, relaySender);
    relayVault.claim(_claims);
    txGas = _lastTxGas();
  }

  /// A new L1 block: the next Inbox message opens a bucket.
  function _nextBlock() internal {
    vm.warp(block.timestamp + 12);
    vm.roll(block.number + 1);
  }

  /// Measures the flow, whose target has `_cap`: 1.4 times the limit or over.
  function _measureFlow(
    string memory _flow,
    string memory _variant,
    string memory _order,
    RelaySpec memory _relaySpec,
    uint64 _limit,
    uint64 _cap
  ) internal returns (FlowGas memory gas) {
    assertGe(uint256(_cap) * 10, uint256(_limit) * 14, "the cap is under 1.4x the limit: raise it");
    gas = _measureFlow(_flow, _variant, _order, _relaySpec, _limit);
  }

  /// Relays the call in a new block at `_limit`, claims it, and logs the flow's report line. The limit holds
  /// between 1.2 and 1.3 times the smallest gas limit the call succeeds with.
  function _measureFlow(
    string memory _flow,
    string memory _variant,
    string memory _order,
    RelaySpec memory _relaySpec,
    uint64 _limit
  ) internal returns (FlowGas memory gas) {
    RelayCall memory call = _relayCall(_relaySpec, _limit);
    OutboxWitness memory claimWitness;
    if (call.request.hasPrecondition) {
      // The precondition's message and the request leave L2 in one transaction: sibling leaves of one proven tree.
      bytes32[] memory pair = new bytes32[](2);
      pair[0] = _relaySpec.preconditionLeaf;
      pair[1] = _requestLeaf(call.request);
      OutboxWitness[] memory witnesses = _proveLeaves(pair);
      call.preconditionWitness = _withFinalization(witnesses[0], _relaySpec.finalization);
      claimWitness = witnesses[1];
    }

    _nextBlock();
    gas.minGasLimit = _minGasLimit(call) + _relaySpec.unstagedGas;
    _assertLimit(string.concat(_flow, "|", _variant, "|", _order), gas.minGasLimit, _limit);
    RelayRun memory run = _execute(call);
    gas.callGas = run.callGas + _relaySpec.unstagedGas;
    gas.executeTxGas = run.txGas + _relaySpec.unstagedGas;
    gas.paidGas = relayLib.paidGas(call.request, gas.callGas);
    assertGe(gas.paidGas, gas.executeTxGas, "the relay's paid gas is under the execute transaction's gas");

    if (!call.request.hasPrecondition) {
      claimWitness = _proveLeaves(_leaves(_requestLeaf(call.request)))[0];
    }
    gas.claimGas = _claim(_claimsOf(call.request, claimWitness));
    uint256 claimCeiling = CLAIM_GAS + LONE_CLAIM_EXCESS_GAS + (relayLatencyTip == 0 ? 0 : LATENCY_TIP_CLAIM_GAS);
    assertLe(gas.claimGas, claimCeiling, "the claim costs more than a lone claim at the deepest path");
    _logFlow(_flow, _variant, _order, gas, _limit, _relaySpec.args.length);
  }

  /// The limit sits between 1.2 and 1.3 times the minimum. A limit off 1.2 times the minimum, rounded up to 5,000,
  /// logs that value: the one to pin.
  function _assertLimit(string memory _row, uint256 _minGasLimit, uint64 _limit) internal pure {
    uint256 pin = ((_minGasLimit * 120 + 99) / 100 + 4999) / 5000 * 5000;
    if (_limit != pin) {
      console2.log(string.concat("LIMIT|", _row, "|", vm.toString(_minGasLimit), "|", vm.toString(pin)));
    }
    assertLe(_minGasLimit * 120 / 100, _limit, "the limit is under 1.2x the minimum: raise it");
    assertLe(_limit, _minGasLimit * 130 / 100 + 5000, "the limit is over 1.3x the minimum: lower it");
  }

  function _withFinalization(OutboxWitness memory _witness, bytes32[] memory _finalization)
    internal
    pure
    returns (OutboxWitness memory witness)
  {
    witness = _witness;
    bytes32[] memory path = new bytes32[](_witness.path.length + _finalization.length);
    for (uint256 i = 0; i < _witness.path.length; i++) {
      path[i] = _witness.path[i];
    }
    for (uint256 i = 0; i < _finalization.length; i++) {
      path[_witness.path.length + i] = _finalization[i];
    }
    witness.path = path;
  }

  /// The smallest ledger bucket, in fields of 31 bytes, that holds the args.
  function _ledgerFields(uint256 _argsLen) internal pure returns (uint256 fields) {
    fields = 16;
    while (fields * 31 < _argsLen) {
      fields *= 2;
    }
    require(fields <= 2048, "the args overflow the largest ledger bucket");
  }

  /// The flow's report line, and a line with its paid gas, which the report sets beside the execute transaction's.
  function _logFlow(
    string memory _flow,
    string memory _variant,
    string memory _order,
    FlowGas memory _gas,
    uint64 _limit,
    uint256 _argsLen
  ) internal pure {
    string memory row = string.concat(_flow, "|", _variant, "|", _order, "|");
    console2.log(
      string.concat(
        string.concat("FLOW|", row),
        string.concat(vm.toString(_gas.callGas), "|", vm.toString(_gas.minGasLimit), "|", vm.toString(_limit), "|"),
        string.concat(vm.toString(_argsLen), "|", vm.toString(_ledgerFields(_argsLen)), "|"),
        string.concat(vm.toString(_gas.executeTxGas), "|", vm.toString(_gas.claimGas))
      )
    );
    console2.log(string.concat("PAID|", row, vm.toString(_gas.paidGas)));
  }
}
