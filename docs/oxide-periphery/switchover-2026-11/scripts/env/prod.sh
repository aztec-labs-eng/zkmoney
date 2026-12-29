# shellcheck shell=bash disable=SC2034
# env/prod.sh: zk.money's prod target takes over the app half of Oxide's v6-prod. Values only, no secrets; lib/common.sh
# derives every other name and refuses any TODO a script needs. Export WALLET, OXIDE or WORK to override them.
TARGET=prod
TIER=prod
OXIDE_ENV=v6-prod

# zk.money's account
ZK_PROFILE=zkmoney-prod
ZK_REGION=eu-west-2
ZK_ACCOUNT=478111025638

# Oxide's account
OX_PROFILE=oxide-prod
OX_REGION=us-east-1
OX_ACCOUNT=432342420910

# The dispatch, for Oxide's only app deployment dep-v6 (apps/current.json). Its entry record requires brg-dai-v6,
# brg-steakusdc-v6, brg-susds-v6, chn-v6, acc-v6, nc-v6, ftb-v6a, rop-v6 and the seven features below; the bridges use
# bfc-v6. This repository has every seed they need. DEPLOYMENT_ID is Oxide's deployment that the app takes over, under
# the same ID. apps/releases.json also lists dep-legacy, which stands for the v5 release and has no entry or operator.
UNIT_TAG=v6
DEPLOYMENT_ID=dep-v6
OPERATOR_ID=rop-v6
OPERATOR_IDS="rop-v6"     # every resolver operator in v6-prod
FEATURES=across,cctp,migdai,migsusds,multistep,sky,swap
EXTRA_DISPATCH_INPUTS="forwarding_table_id=ftb-v6a"

# Oxide's last root run for v6-prod: aztec-labs-eng/oxide's "Deploy Oxide / v6-prod / v6" of 2026-11-25 (main 6136249aa),
# whose artifact is deployment-root-dep-v6-45596680734. static_gates.sh refuses a run whose plan is not the pulled
# state's last plan. Find a newer one with
#   gh run list --repo aztec-labs-eng/oxide --workflow deploy-oxide.yml --status success --limit 50 \
#     --json databaseId,displayTitle,createdAt --jq '.[] | select(.displayTitle | startswith("Deploy Oxide / v6-prod /"))'
OX_ROOT_RUN=45596680734

# The mainnet RPC URL carries a provider key, so this file never holds it: export ETH_RPC_URL before running a script.
# Take it from Oxide's secret, without printing it:
#   export ETH_RPC_URL=$(aws secretsmanager get-secret-value --profile oxide-prod --region us-east-1 \
#     --secret-id oxide/v6-prod/shared/l1-rpc-url --query SecretString --output text)
# or, after copy_params.sh, from zk.money's /obsidion/prod/oxide-periphery/prod/deploy/L1_RPC_URL. lib/common.sh refuses
# an RPC that does not serve targets/prod.json's chain.
ETH_RPC_URL=${ETH_RPC_URL:-}
WALLET=${WALLET:-$HOME/obsidion-wallet}  # obsidion-wallet checkout at the commit to deploy, after pnpm bootstrap
OXIDE=${OXIDE:-$HOME/oxide}              # oxide checkout at WALLET's vendor/oxide commit, with node_modules installed
WORK=${WORK:-$HOME/switchover/$TARGET}   # every output; lib/common.sh makes it mode 700
