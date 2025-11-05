const path = require("path")

const pxeSubpathMap = {
  "@aztec/pxe/client/lazy": path.resolve(
    __dirname,
    "../../pxe/dest/entrypoints/client/lazy/index.js",
  ),
  "@aztec/pxe/client/bundle": path.resolve(
    __dirname,
    "../../pxe/dest/entrypoints/client/bundle/index.js",
  ),
  "@aztec/pxe/server": path.resolve(__dirname, "../../pxe/dest/entrypoints/server/index.js"),
  "@aztec/pxe/config": path.resolve(__dirname, "../../pxe/dest/config/index.js"),
  "@aztec/pxe/storage": path.resolve(__dirname, "../../pxe/dest/storage/index.js"),
  "@aztec/pxe/simulator": path.resolve(
    __dirname,
    "../../pxe/dest/contract_function_simulator/index.js",
  ),
}

const foundationSubpathMap = {
  "@aztec/foundation/abi": path.resolve(__dirname, "../../foundation/dest/abi/index.js"),
  "@aztec/foundation/array": path.resolve(__dirname, "../../foundation/dest/array/index.js"),
  "@aztec/foundation/async-map": path.resolve(
    __dirname,
    "../../foundation/dest/async-map/index.js",
  ),
  "@aztec/foundation/async-pool": path.resolve(
    __dirname,
    "../../foundation/dest/async-pool/index.js",
  ),
  "@aztec/foundation/bigint": path.resolve(__dirname, "../../foundation/dest/bigint/index.js"),
  "@aztec/foundation/bigint-buffer": path.resolve(
    __dirname,
    "../../foundation/dest/bigint-buffer/index.js",
  ),
  "@aztec/foundation/buffer": path.resolve(__dirname, "../../foundation/dest/buffer/index.js"),
  "@aztec/foundation/collection": path.resolve(
    __dirname,
    "../../foundation/dest/collection/index.js",
  ),
  "@aztec/foundation/committable": path.resolve(
    __dirname,
    "../../foundation/dest/committable/index.js",
  ),
  "@aztec/foundation/config": path.resolve(__dirname, "../../foundation/dest/config/index.js"),
  "@aztec/foundation/crypto": path.resolve(__dirname, "../../foundation/dest/crypto/index.js"),
  "@aztec/foundation/decorators": path.resolve(
    __dirname,
    "../../foundation/dest/decorators/index.js",
  ),
  "@aztec/foundation/error": path.resolve(__dirname, "../../foundation/dest/error/index.js"),
  "@aztec/foundation/eth-address": path.resolve(
    __dirname,
    "../../foundation/dest/eth-address/index.js",
  ),
  "@aztec/foundation/eth-signature": path.resolve(
    __dirname,
    "../../foundation/dest/eth-signature/index.js",
  ),
  "@aztec/foundation/fields": path.resolve(__dirname, "../../foundation/dest/fields/index.js"),
  "@aztec/foundation/fs": path.resolve(__dirname, "../../foundation/dest/fs/index.js"),
  "@aztec/foundation/iterable": path.resolve(__dirname, "../../foundation/dest/iterable/index.js"),
  "@aztec/foundation/json-rpc": path.resolve(__dirname, "../../foundation/dest/json-rpc/index.js"),
  "@aztec/foundation/json-rpc/client": path.resolve(
    __dirname,
    "../../foundation/dest/json-rpc/client/index.js",
  ),
  "@aztec/foundation/json-rpc/server": path.resolve(
    __dirname,
    "../../foundation/dest/json-rpc/server/index.js",
  ),
  "@aztec/foundation/json-rpc/undici": path.resolve(
    __dirname,
    "../../foundation/dest/json-rpc/client/undici.js",
  ),
  "@aztec/foundation/json-rpc/test": path.resolve(
    __dirname,
    "../../foundation/dest/json-rpc/test/index.js",
  ),
  "@aztec/foundation/log": path.resolve(__dirname, "../../foundation/dest/log/index.js"),
  "@aztec/foundation/message": path.resolve(__dirname, "../../foundation/dest/message/index.js"),
  "@aztec/foundation/mutex": path.resolve(__dirname, "../../foundation/dest/mutex/index.js"),
  "@aztec/foundation/noir": path.resolve(__dirname, "../../foundation/dest/noir/index.js"),
  "@aztec/foundation/number": path.resolve(__dirname, "../../foundation/dest/number/index.js"),
  "@aztec/foundation/promise": path.resolve(__dirname, "../../foundation/dest/promise/index.js"),
  "@aztec/foundation/queue": path.resolve(__dirname, "../../foundation/dest/queue/index.js"),
  "@aztec/foundation/retry": path.resolve(__dirname, "../../foundation/dest/retry/index.js"),
  "@aztec/foundation/running-promise": path.resolve(
    __dirname,
    "../../foundation/dest/running-promise/index.js",
  ),
  "@aztec/foundation/schemas": path.resolve(__dirname, "../../foundation/dest/schemas/index.js"),
  "@aztec/foundation/serialize": path.resolve(
    __dirname,
    "../../foundation/dest/serialize/index.js",
  ),
  "@aztec/foundation/sleep": path.resolve(__dirname, "../../foundation/dest/sleep/index.js"),
  "@aztec/foundation/string": path.resolve(__dirname, "../../foundation/dest/string/index.js"),
  "@aztec/foundation/testing": path.resolve(__dirname, "../../foundation/dest/testing/index.js"),
  "@aztec/foundation/testing/files": path.resolve(
    __dirname,
    "../../foundation/dest/testing/files/index.js",
  ),
  "@aztec/foundation/timer": path.resolve(__dirname, "../../foundation/dest/timer/index.js"),
  "@aztec/foundation/transport": path.resolve(
    __dirname,
    "../../foundation/dest/transport/index.js",
  ),
  "@aztec/foundation/trees": path.resolve(__dirname, "../../foundation/dest/trees/index.js"),
  "@aztec/foundation/types": path.resolve(__dirname, "../../foundation/dest/types/index.js"),
  "@aztec/foundation/url": path.resolve(__dirname, "../../foundation/dest/url/index.js"),
  "@aztec/foundation/validation": path.resolve(
    __dirname,
    "../../foundation/dest/validation/index.js",
  ),
}

const kvStoreSubpathMap = {
  "@aztec/kv-store/config": path.resolve(__dirname, "../../kv-store/dest/config.js"),
  "@aztec/kv-store/indexeddb": path.resolve(__dirname, "../../kv-store/dest/indexeddb/index.js"),
  "@aztec/kv-store/interfaces": path.resolve(__dirname, "../../kv-store/dest/interfaces/index.js"),
  "@aztec/kv-store/lmdb": path.resolve(__dirname, "../../kv-store/dest/lmdb/index.js"),
  "@aztec/kv-store/lmdb-v2": path.resolve(__dirname, "../../kv-store/dest/lmdb-v2/index.js"),
  "@aztec/kv-store/sqlite": path.resolve(__dirname, "../../kv-store/dest/sqlite/index.js"),
  "@aztec/kv-store/stores": path.resolve(__dirname, "../../kv-store/dest/stores/index.js"),
  "@aztec/kv-store/utils": path.resolve(__dirname, "../../kv-store/dest/utils.js"),
}

const simulatorSubpathMap = {
  "@aztec/simulator/client": path.resolve(__dirname, "../../simulator/dest/client.js"),
  "@aztec/simulator/common": path.resolve(__dirname, "../../simulator/dest/common/index.js"),
  "@aztec/simulator/native": path.resolve(__dirname, "../../simulator/dest/native/index.js"),
  "@aztec/simulator/private": path.resolve(__dirname, "../../simulator/dest/private/index.js"),
  "@aztec/simulator/public": path.resolve(__dirname, "../../simulator/dest/public/index.js"),
  "@aztec/simulator/server": path.resolve(__dirname, "../../simulator/dest/server.js"),
  "@aztec/simulator/testing": path.resolve(__dirname, "../../simulator/dest/testing.js"),
}

const bbProverSubpathMap = {
  "@aztec/bb-prover/bb": path.resolve(__dirname, "../../bb-prover/dest/bb/index.js"),
  "@aztec/bb-prover/config": path.resolve(__dirname, "../../bb-prover/dest/config.js"),
  "@aztec/bb-prover/honk": path.resolve(__dirname, "../../bb-prover/dest/honk.js"),
  "@aztec/bb-prover/instrumentation": path.resolve(
    __dirname,
    "../../bb-prover/dest/instrumentation.js",
  ),
  "@aztec/bb-prover/internalized": path.resolve(
    __dirname,
    "../../bb-prover/dest/internalized/index.js",
  ),
  "@aztec/bb-prover/prover": path.resolve(__dirname, "../../bb-prover/dest/prover/index.js"),
  "@aztec/bb-prover/stats": path.resolve(__dirname, "../../bb-prover/dest/stats.js"),
  "@aztec/bb-prover/client/wasm/bundle": path.resolve(
    __dirname,
    "../../bb-prover/dest/prover/client/wasm/bundle.js",
  ),
  "@aztec/bb-prover/client/wasm/lazy": path.resolve(
    __dirname,
    "../../bb-prover/dest/prover/client/wasm/lazy.js",
  ),
  "@aztec/bb-prover/client/native": path.resolve(
    __dirname,
    "../../bb-prover/dest/prover/client/native/bb_native_private_kernel_prover.js",
  ),
  "@aztec/bb-prover/client/rn": path.resolve(
    __dirname,
    "../../bb-prover/dest/prover/client/rn/bb_rn_private_kernel_prover.js",
  ),
  "@aztec/bb-prover/verifier": path.resolve(__dirname, "../../bb-prover/dest/verifier/index.js"),
  "@aztec/bb-prover/test": path.resolve(__dirname, "../../bb-prover/dest/test/index.js"),
}

module.exports = {
  pxeSubpathMap,
  foundationSubpathMap,
  kvStoreSubpathMap,
  simulatorSubpathMap,
  bbProverSubpathMap,
}
