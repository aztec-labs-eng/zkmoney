// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

/// @notice Minimal Curve StableSwap exchange surface.
///         Declared as void so calls work for both legacy StableSwap (3pool,
///         no return) and StableSwap-NG (returns uint256, discarded here).
interface ICurvePool {
  function exchange(int128 i, int128 j, uint256 dx, uint256 min_dy) external;
}
