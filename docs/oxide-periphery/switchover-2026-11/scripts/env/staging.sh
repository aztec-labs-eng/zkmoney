# shellcheck shell=bash disable=SC2034
# env/staging.sh: zk.money's staging target takes over the app half of Oxide's v6-staging. Values only, no secrets;
# lib/common.sh derives every other name. Export WALLET, OXIDE or WORK before running a script to override them.
TARGET=staging
TIER=staging
OXIDE_ENV=v6-staging

# zk.money's account
ZK_PROFILE=zkmoney-staging
ZK_REGION=eu-west-2
ZK_ACCOUNT=482881544723

# Oxide's account
OX_PROFILE=oxide-staging
OX_REGION=us-east-1
OX_ACCOUNT=469938015483

# The dispatch, for Oxide's current deployment dep-v6b (apps/current.json). Its entry record requires bfc-v6b,
# brg-susds-v6b, brg-tst-v6b, chn-v6b, acc-v6, nc-v6b, ftb-v6c, rop-v6b and the four features below. DEPLOYMENT_ID is
# Oxide's deployment that the app takes over, under the same ID.
UNIT_TAG=v6b
DEPLOYMENT_ID=dep-v6b
OPERATOR_ID=rop-v6b
OPERATOR_IDS="rop-v6 rop-v6b"   # every resolver operator in v6-staging; a dispatch creates the containers of OPERATOR_ID only
FEATURES=migv12,migv12sky,multistep=fea-multistep-v6c,sky
EXTRA_DISPATCH_INPUTS="accounts_id=acc-v6 forwarding_table_id=ftb-v6c"

# The other app deployment, dep-v6. Its entry record requires bfc-v6, brg-susds-v6, brg-tst-v6, chn-v6, acc-v6, nc-v6,
# ftb-v6, rop-v6, fea-migv12-v6, fea-migv12sky-v6 and fea-sky-v6, which are all the defaults of unit tag v6. To dispatch
# it, replace the dispatch lines above (OPERATOR_IDS stays). The workflow's preflight refuses it until the repository has
# its seeds: features/fea-{migv12,migv12sky,sky}-v6, forwarding-tables/ftb-v6 and name-cores/nc-v6 in the deployer's
# v6-staging seeds, and bridge-factories/bfc-v6 and bridges/brg-{susds,tst}-v6 in vendor/oxide's. Its app contracts are
# also not in Oxide's v6-staging root state (only the shared accounts, name registry and fee token are), so the root
# would plan them as new rather than reuse them: settle how to adopt dep-v6 before dispatching it.
#   UNIT_TAG=v6
#   DEPLOYMENT_ID=dep-v6
#   OPERATOR_ID=rop-v6
#   FEATURES=migv12,migv12sky,sky
#   EXTRA_DISPATCH_INPUTS=""
# apps/releases.json also lists dep-legacy, whose gateway is a CloudFront URL. It has no entry record and no operator, so
# there is nothing to dispatch for it.

# Oxide's last root run for v6-staging: aztec-labs-eng/oxide's "Deploy Oxide / v6-staging / v6b" of 2026-11-25 (main
# 6136249aa), whose artifact is deployment-root-dep-v6b-45586208914. Find a newer one with
#   gh run list --repo aztec-labs-eng/oxide --workflow deploy-oxide.yml --status success --limit 50 \
#     --json databaseId,displayTitle,createdAt --jq '.[] | select(.displayTitle | startswith("Deploy Oxide / v6-staging /"))'
# static_gates.sh refuses a run whose plan is not the last plan of the pulled state.
OX_ROOT_RUN=45586208914

ETH_RPC_URL=https://rpc.sepolia.ethpandaops.io
WALLET=${WALLET:-$HOME/obsidion-wallet}  # obsidion-wallet checkout at the commit to deploy, after pnpm bootstrap
OXIDE=${OXIDE:-$HOME/oxide}              # oxide checkout at WALLET's vendor/oxide commit, with node_modules installed
WORK=${WORK:-$HOME/switchover/$TARGET}   # every output; lib/common.sh makes it mode 700
