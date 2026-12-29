# shellcheck shell=bash disable=SC2034
# env/dev.sh: zk.money's dev target takes over the app half of Oxide's v6-dev. Values only, no secrets; lib/common.sh
# derives every other name. Export WALLET, OXIDE or WORK before running a script to override them.
TARGET=dev
TIER=dev
OXIDE_ENV=v6-dev

# zk.money's account
ZK_PROFILE=zkmoney-dev
ZK_REGION=eu-west-2
ZK_ACCOUNT=537528034684

# Oxide's account: Oxide's v6-dev lives in zk.money's dev account
OX_PROFILE=zkmoney-dev
OX_REGION=eu-west-2
OX_ACCOUNT=537528034684

# The dispatch. DEPLOYMENT_ID is Oxide's deployment that the app takes over, under the same ID.
UNIT_TAG=globals
DEPLOYMENT_ID=dep-globals
OPERATOR_ID=rop-globals
OPERATOR_IDS="rop-globals"   # every resolver operator in the environment, for seed_secrets_from_oxide.sh $OPERATOR_IDS
FEATURES=multistep,sky
EXTRA_DISPATCH_INPUTS=""     # further optional unit inputs of the workflow, as name=value separated by spaces

# Oxide's last v6-dev root run (aztec-labs-eng/oxide, "Deploy Oxide / v6-dev / globals"); static_gates.sh reads its vars
OX_ROOT_RUN=45576081431

ETH_RPC_URL=https://rpc.sepolia.ethpandaops.io
WALLET=${WALLET:-$HOME/obsidion-wallet}  # obsidion-wallet checkout at the commit to deploy, after pnpm bootstrap
OXIDE=${OXIDE:-$HOME/oxide}              # oxide checkout at WALLET's vendor/oxide commit, with node_modules installed
WORK=${WORK:-$HOME/switchover/$TARGET}   # every output; lib/common.sh makes it mode 700
