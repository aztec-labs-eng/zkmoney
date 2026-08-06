#!/usr/bin/env bash
# The Podfile post_install hook forces FMT_USE_CONSTEVAL=0; assert it actually applied,
# since an upstream fmt rename would silently drop the patch.

set -euo pipefail

fmt_base=packages/mobile/bb-rn-tester/ios/Pods/fmt/include/fmt/base.h

if [ ! -f "${fmt_base}" ]; then
  echo "::warning::${fmt_base} not present — fmt may have been removed from the pod graph"
  exit 0
fi

if ! grep -q 'Patched by Podfile: force FMT_USE_CONSTEVAL=0' "${fmt_base}"; then
  echo "::error::fmt base.h is present but the FMT_USE_CONSTEVAL=0 patch did not apply — upstream fmt likely renamed the guard line; update the Podfile post_install hook"
  exit 1
fi
