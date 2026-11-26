// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

// zk.money's copies of the Oxide constants that only zk.money reads, in the format of Oxide's generated mirror, with
// the values of noir-projects/oxide_lib/src/constants.nr (scripts/check-constants.mjs). K1_N_HI and K1_N_LO are here
// too: Oxide's Noir keeps them, but its Solidity mirror no longer carries them.
library ZkMoneyConstants {
  uint128 internal constant MAX_PRIORITY_FEE_WEI = 100000000;
  bytes32 internal constant DOM_SEP__STEALTH_K = bytes32(0x008b6a41145c2309231109ae29649177a76f92d7df34703281d44018b565e9f3);
  uint32 internal constant MAX_NONCE = 1000000;
  uint128 internal constant K1_N_HI = 0xfffffffffffffffffffffffffffffffe;
  uint128 internal constant K1_N_LO = 0xbaaedce6af48a03bbfd25e8cd0364141;
  uint128 internal constant K1_P_HI = 0xffffffffffffffffffffffffffffffff;
  uint128 internal constant K1_P_LO = 0xfffffffffffffffffffffffefffffc2f;
  uint32 internal constant L1_OPERATION_METADATA_FIELDS = 6;
  uint32 internal constant L1_OPERATION_CALLDATA_FIELDS_2K = 67;
  uint32 internal constant L1_OPERATION_CALLDATA_FIELDS_4K = 133;
  uint32 internal constant L1_OPERATION_CALLDATA_FIELDS_16K = 529;
  uint32 internal constant L1_OPERATION_CALLDATA_FIELDS_32K = 1058;
  uint32 internal constant L1_OPERATION_CALLDATA_FIELDS_64K = 2115;
  uint32 internal constant L1_OPERATION_CALLDATA_FIELDS_128K = 4229;
}
