# ---------- L1 observer alarms ----------

# These alarms read only the observer's metrics. The observer runs every 5 minutes and records each
# gauge once per run. Balance gauges are grouped by the token that each contract uses. The token alarms are created
# once for each configured token symbol, so each one keeps its threshold on one token. The migration subsidy alarm
# takes the MIN over the per-label gauges, so an empty subsidy of one label fires.
#
# The frozen and balance alarms ignore missing data: a late run leaves a window empty, and that must not clear a
# state that holds until someone acts. The stopped alarm reports a lasting gap.
locals {
  observer_where         = "WHERE \"service.name\" = 'oxide-l1-observer' AND \"deployment.environment.name\" = '${var.deployment_env_name}'"
  observer_token_symbols = length(var.token_symbols) == 0 ? [""] : var.token_symbols
  observer_token_where = {
    for symbol in local.observer_token_symbols :
    symbol => symbol == "" ? local.observer_where : "${local.observer_where} AND \"oxide.l1_observer.token_symbol\" = '${symbol}'"
  }
  observer_token_suffix  = { for symbol in local.observer_token_symbols : symbol => symbol == "" ? "" : "-${symbol}" }
  observer_dims_base     = "\"deployment.environment.name\", \"service.name\", \"service.version\""
  observer_dims_token    = "\"deployment.environment.name\", \"oxide.l1_observer.token_symbol\", \"service.name\""
  observer_dims_label    = "\"deployment.environment.name\", \"oxide.l1_observer.deployment_label\", \"service.name\""
  observer_dims_balance  = "\"deployment.environment.name\", \"oxide.l1_observer.deployment_label\", \"oxide.l1_observer.token_symbol\", \"service.name\""
  observer_dims_portal   = "\"deployment.environment.name\", \"oxide.l1_observer.deployment_label\", \"oxide.l1_observer.portal_address\", \"oxide.l1_observer.token_symbol\", \"service.name\""
  observer_dims_check    = "\"deployment.environment.name\", \"oxide.l1_observer.check_name\", \"service.name\""
  observer_dims_funder   = "\"deployment.environment.name\", \"oxide.l1_observer.deployment_label\", \"oxide.l1_observer.fee_pool_funder\", \"service.name\""
  observer_alarm_actions = var.alarm_sns_topic_arn == "" ? [] : [var.alarm_sns_topic_arn]

  observer_alarm_mi = {
    portal_frozen      = "SELECT MAX(\"oxide.l1_observer.portal.frozen\") FROM SCHEMA(\"Oxide\", ${local.observer_dims_base}) ${local.observer_where}"
    escrow_balance     = "SELECT MAX(\"oxide.l1_observer.portal_escrow_balance\") FROM SCHEMA(\"Oxide\", ${local.observer_dims_token}) ${local.observer_where}"
    proven_tip_overdue = "SELECT MAX(\"oxide.l1_observer.l2.proven_tip_overdue\") FROM SCHEMA(\"Oxide\", ${local.observer_dims_label}) ${local.observer_where}"
    check_failed       = "SELECT SUM(\"oxide.l1_observer.check.failed\") FROM SCHEMA(\"Oxide\", ${local.observer_dims_check}) ${local.observer_where}"
    claimable          = "SELECT MAX(\"oxide.l1_observer.withdrawal.claimable_unclaimed\") FROM SCHEMA(\"Oxide\", ${local.observer_dims_label}) ${local.observer_where}"
    fee_headroom       = "SELECT MIN(\"oxide.l1_observer.claim_fpc.fee_headroom\") FROM SCHEMA(\"Oxide\", ${local.observer_dims_label}) ${local.observer_where}"
    unmatched          = "SELECT MAX(\"oxide.l1_observer.withdrawal.unmatched\") FROM SCHEMA(\"Oxide\", ${local.observer_dims_label}) ${local.observer_where}"
    relay_balance      = "SELECT MIN(\"oxide.l1_observer.relay.ledger_balance\") FROM SCHEMA(\"Oxide\", ${local.observer_dims_label}) ${local.observer_where}"
    fee_juice          = "SELECT MIN(\"oxide.l1_observer.claim_fpc.fee_juice_balance\") FROM SCHEMA(\"Oxide\", ${local.observer_dims_label}) ${local.observer_where}"
    fee_pool           = "SELECT MIN(\"oxide.l1_observer.fee_pool.balance\") FROM SCHEMA(\"Oxide\", ${local.observer_dims_label}) ${local.observer_where}"
    funder_time_left   = "SELECT MIN(\"oxide.l1_observer.fee_pool.funder_time_left\") FROM SCHEMA(\"Oxide\", ${local.observer_dims_funder}) ${local.observer_where}"
    relay_expired      = "SELECT MAX(\"oxide.l1_observer.relay.request.expired\") FROM SCHEMA(\"Oxide\", ${local.observer_dims_label}) ${local.observer_where}"
    relay_pending_age  = "SELECT MAX(\"oxide.l1_observer.relay.request.pending_oldest_age\") FROM SCHEMA(\"Oxide\", ${local.observer_dims_label}) ${local.observer_where}"
  }

  observer_token_alarm_mi = {
    for symbol, where in local.observer_token_where : symbol => {
      fpc_funder_bounty = "SELECT MIN(\"oxide.l1_observer.fpc_funder.bounty\") FROM SCHEMA(\"Oxide\", ${local.observer_dims_token}) ${where}"
      migration_subsidy = "SELECT MIN(\"oxide.l1_observer.migration.subsidy_balance\") FROM SCHEMA(\"Oxide\", ${local.observer_dims_balance}) ${where}"
    }
  }
}

# The funder is a pass-through: it collects portal cuts and registration fees, and anyone converts the balance to
# Fee Juice for the L2 ClaimFPC. The caller's bounty grows with the balance and with the time since the last
# conversion, and a caller converts once the bounty covers its gas. A bounty that stays above a clearly profitable
# level means nobody converts, so the ClaimFPC stops being refilled. The bounty only rises until a conversion resets
# it, so the alarm stays in ALARM for the whole outage and recovers on the next conversion.
resource "aws_cloudwatch_metric_alarm" "fpc_funder_stuck" {
  for_each = local.observer_token_alarm_mi

  alarm_name        = "zkmoney-l1-observer-fpc-funder-stuck-${var.target}${local.observer_token_suffix[each.key]}"
  alarm_description = "The FPC funder has offered a bounty of at least ${var.fpc_funder_bounty_tokens} tokens for ${var.fpc_funder_bounty_minutes} minutes, and nobody converted it to Fee Juice, so the L2 ClaimFPC is not refilled. Call swapAndDepositAsFeeJuice() on the funder."

  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = var.fpc_funder_bounty_tokens
  evaluation_periods  = var.fpc_funder_bounty_minutes / 5
  datapoints_to_alarm = var.fpc_funder_bounty_minutes / 5
  treat_missing_data  = "ignore"

  metric_query {
    id          = "bounty"
    expression  = each.value.fpc_funder_bounty
    period      = 300
    return_data = true
  }

  alarm_actions = local.observer_alarm_actions
  ok_actions    = local.observer_alarm_actions
  tags          = var.tags
}

resource "aws_cloudwatch_metric_alarm" "portal_frozen" {
  alarm_name        = "zkmoney-l1-observer-portal-frozen-${var.target}"
  alarm_description = "A portal in the manifest is frozen. Deposits and withdrawals stop, and users can only take refunds. The deploy renounces portal ownership, so a freeze means the canonical rollup moved. First, read the portal's Frozen event on L1 and check the canonical rollup in the Aztec Registry."

  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 1
  evaluation_periods  = 1
  treat_missing_data  = "ignore"

  metric_query {
    id          = "frozen"
    expression  = local.observer_alarm_mi.portal_frozen
    period      = 300
    return_data = true
  }

  alarm_actions = local.observer_alarm_actions
  ok_actions    = local.observer_alarm_actions
  tags          = var.tags
}

# Metric math cannot read a Metrics Insights query, so this alarm names the gauge's exact dimensions, including the
# token symbol the observer reads from the ERC-20 contract. It is created once for each configured symbol, and not at
# all without one.
resource "aws_cloudwatch_metric_alarm" "escrow_drop" {
  for_each = toset(var.token_symbols)

  alarm_name        = "zkmoney-l1-observer-escrow-drop-${var.target}-${each.key}"
  alarm_description = "Portal escrow fell by more than ${var.escrow_drop_alarm_tokens} ${each.key} from one hour to the next, net of deposits. Withdrawals have no L1 rate limit, so a drain shows here first. First, list the portal's recent WithdrawalOrRefund and token Transfer events on L1 and compare them with the TEE router logs."

  comparison_operator = "GreaterThanThreshold"
  threshold           = var.escrow_drop_alarm_tokens
  evaluation_periods  = 1
  treat_missing_data  = "notBreaching"

  metric_query {
    id          = "drop"
    expression  = "-DIFF(escrow)"
    label       = "Escrow drop since the previous hour"
    return_data = true
  }

  metric_query {
    id          = "escrow"
    return_data = false

    metric {
      namespace   = "Oxide"
      metric_name = "oxide.l1_observer.portal_escrow_balance"
      dimensions = {
        "service.name"                   = "oxide-l1-observer"
        "deployment.environment.name"    = var.deployment_env_name
        "oxide.l1_observer.token_symbol" = each.key
      }
      period = 3600
      stat   = "Minimum"
    }
  }

  alarm_actions = local.observer_alarm_actions
  ok_actions    = local.observer_alarm_actions
  tags          = var.tags
}

# Only missing data breaches: a stopped observer, a failed run and a broken metrics path all stop the escrow gauge.
resource "aws_cloudwatch_metric_alarm" "stopped" {
  alarm_name        = "zkmoney-l1-observer-stopped-${var.target}"
  alarm_description = "The L1 observer has not published the escrow balance for ${var.missing_alarm_minutes} minutes. The freeze, escrow and migration subsidy alarms cannot fire while this is active. First, read the observer Lambda log group, then check the L1 RPC."

  comparison_operator = "LessThanThreshold"
  threshold           = 0
  evaluation_periods  = ceil(var.missing_alarm_minutes / 5)
  datapoints_to_alarm = ceil(var.missing_alarm_minutes / 5)
  treat_missing_data  = "breaching"

  metric_query {
    id          = "escrow"
    expression  = local.observer_alarm_mi.escrow_balance
    period      = 300
    return_data = true
  }

  alarm_actions = local.observer_alarm_actions
  ok_actions    = local.observer_alarm_actions
  tags          = var.tags
}

resource "aws_cloudwatch_metric_alarm" "lambda_errors" {
  alarm_name        = "zkmoney-l1-observer-errors-${var.target}"
  alarm_description = "The L1 observer Lambda failed at least ${var.lambda_error_alarm_count} times within 15 minutes. The Lambda runtime writes each error and its stack trace to the observer log group."
  namespace         = "AWS/Lambda"
  metric_name       = "Errors"
  dimensions        = { FunctionName = local.name }

  statistic           = "Sum"
  period              = 900
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = var.lambda_error_alarm_count
  treat_missing_data  = "notBreaching"

  alarm_actions = local.observer_alarm_actions
  ok_actions    = local.observer_alarm_actions
  tags          = var.tags
}

# The L2 checks publish per manifest label, and each query takes the MAX or SUM over the labels, so one alarm covers
# every deployment of the env. A label that stays stale keeps an alarm active, so a retired label must leave the
# manifest. Missing data is ignored: the stopped alarm reports a dead observer, and the check alarm reports a check
# that ran and failed.
resource "aws_cloudwatch_metric_alarm" "l2_proven_tip_stale" {
  alarm_name        = "zkmoney-l1-observer-l2-proven-tip-stale-${var.target}"
  alarm_description = "The rollup of a deployment in this environment has not proven an epoch within its proof submission window, about 77 minutes on testnet, for 15 minutes. Users cannot claim withdrawals on L1 until the rollup proves new epochs. The alarm takes the MAX over the labels, so remove a retired label from the manifest when its rollup stops. First check the observer dashboard, then the Aztec node of the label and the rollup's proving status."

  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  evaluation_periods  = 3
  datapoints_to_alarm = 3
  treat_missing_data  = "ignore"

  metric_query {
    id          = "overdue"
    expression  = local.observer_alarm_mi.proven_tip_overdue
    period      = 300
    return_data = true
  }

  alarm_actions = local.observer_alarm_actions
  ok_actions    = local.observer_alarm_actions
  tags          = var.tags
}

resource "aws_cloudwatch_metric_alarm" "check_failed" {
  alarm_name        = "zkmoney-l1-observer-check-failed-${var.target}"
  alarm_description = "At least ${var.check_failure_count} observer checks failed within ${var.check_failure_minutes} minutes. A check fails when it does not finish or fails for a label, and one run counts once per failed check. The labels that worked still published. The check_name dimension names the failed check, and the observer log names the check, the label, and the error. First read the observer log. For nodes, l2_tips, or l2_fees, check the Aztec node of the label. For withdrawals, check the Aztec node of the label and the L1 RPC. For tracked_operations, which is the relay check, check them too, and the relay and fee contracts of the label in the manifest. For migrations, which reads only L1, check the L1 RPC and the migration executors and subsidies of the label in the manifest."

  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = var.check_failure_count
  evaluation_periods  = 1
  treat_missing_data  = "notBreaching"

  metric_query {
    id          = "failed"
    expression  = local.observer_alarm_mi.check_failed
    period      = var.check_failure_minutes * 60
    return_data = true
  }

  alarm_actions = local.observer_alarm_actions
  ok_actions    = local.observer_alarm_actions
  tags          = var.tags
}

resource "aws_cloudwatch_metric_alarm" "withdrawals_unclaimed" {
  alarm_name        = "zkmoney-l1-observer-withdrawals-unclaimed-${var.target}"
  alarm_description = "For 15 minutes, a proven L2 withdrawal of a deployment is not claimed on L1 for longer than OXIDE_L1_OBSERVER_WITHDRAWAL_STUCK_AFTER_SECONDS (2 hours by default) after the first L1 proof of its checkpoint. The user's funds have left L2 and are not paid on L1. On a frozen portal, only withdrawals up to the freeze checkpoint count. The dashboard shows the count and the oldest age per label. A relayer of aztec-relay runs the release once the request's block is proven. First check oxide.l1_observer.relay.request.pending and oxide.l1_observer.relay.request.expired of the label: a release that no relayer ran shows there. Then compare the L1 gas price at oxide.l1_observer.l1.base_fee_gwei with the price cap of the request, because a relayer does not run a request that pays less than its gas. If no relayer picks it up, finalize the withdrawal by hand with the ops script."

  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  evaluation_periods  = 3
  datapoints_to_alarm = 3
  treat_missing_data  = "ignore"

  metric_query {
    id          = "claimable"
    expression  = local.observer_alarm_mi.claimable
    period      = 300
    return_data = true
  }

  alarm_actions = local.observer_alarm_actions
  ok_actions    = local.observer_alarm_actions
  tags          = var.tags
}

# The relay alarms read the gauges of the relay check, one series per manifest label. A label that names no relay
# deployment has none of these gauges, and missing data is ignored, so its environment raises no relay alarm. The
# observer publishes a gauge only when the telemetry registry of the pinned Oxide defines it
# (packages/backend/l1-observer/README.md, "Relay check"), so these alarms have no data at a pin without the relay
# gauges.
#
# The balance alarms take the MIN over the labels, and each stays active until someone funds the balance.
resource "aws_cloudwatch_metric_alarm" "relay_balance_low" {
  alarm_name        = "zkmoney-l1-observer-relay-balance-low-${var.target}"
  alarm_description = "The ClaimFPC of a label holds less than ${var.relay_balance_low_tokens} AZTEC in the relay ledger. The ledger debits the max cost of each relay request from this balance, so a sponsored transaction that asks for a relay fails once it runs out. First, call depositAsRelayBalance() on the relay funder (relayFunder in the manifest), then consume the credit message with credit on the L2 ledger. Then return the remainder in the vault (oxide.l1_observer.relay.vault_remainder) with pushRemainder() on the vault and credit on the ledger. If the funder pulls nothing, check oxide.l1_observer.fee_pool.funder_available and oxide.l1_observer.fee_pool.balance."

  comparison_operator = "LessThanThreshold"
  threshold           = var.relay_balance_low_tokens
  evaluation_periods  = 1
  treat_missing_data  = "ignore"

  metric_query {
    id          = "balance"
    expression  = local.observer_alarm_mi.relay_balance
    period      = 300
    return_data = true
  }

  alarm_actions = local.observer_alarm_actions
  ok_actions    = local.observer_alarm_actions
  tags          = var.tags
}

resource "aws_cloudwatch_metric_alarm" "fee_juice_low" {
  alarm_name        = "zkmoney-l1-observer-fee-juice-low-${var.target}"
  alarm_description = "The ClaimFPC of a label holds less than ${var.fee_juice_low_tokens} AZTEC of fee juice. It pays the L2 fee of every sponsored transaction from this balance, so they fail once it runs out. First, call depositAsFeeJuice() on the FPC funder (fees.fpcFunderFeePool in the manifest), then claim the deposit on L2 with refuel on the ClaimFPC. If the funder pulls nothing, check oxide.l1_observer.fee_pool.funder_available and oxide.l1_observer.fee_pool.balance."

  comparison_operator = "LessThanThreshold"
  threshold           = var.fee_juice_low_tokens
  evaluation_periods  = 1
  treat_missing_data  = "ignore"

  metric_query {
    id          = "balance"
    expression  = local.observer_alarm_mi.fee_juice
    period      = 300
    return_data = true
  }

  alarm_actions = local.observer_alarm_actions
  ok_actions    = local.observer_alarm_actions
  tags          = var.tags
}

resource "aws_cloudwatch_metric_alarm" "fee_pool_low" {
  alarm_name        = "zkmoney-l1-observer-fee-pool-low-${var.target}"
  alarm_description = "The FeePool of a label holds less than ${var.fee_pool_low_tokens} AZTEC. Both funders of the ClaimFPC pull from it, so its fee juice and its relay balance stop being refilled once it is empty. Convert the fee jar's balance to AZTEC in the FeePool, or deposit AZTEC into the FeePool. The dashboard compares the relay cost with the fees that come in."

  comparison_operator = "LessThanThreshold"
  threshold           = var.fee_pool_low_tokens
  evaluation_periods  = 1
  treat_missing_data  = "ignore"

  metric_query {
    id          = "balance"
    expression  = local.observer_alarm_mi.fee_pool
    period      = 300
    return_data = true
  }

  alarm_actions = local.observer_alarm_actions
  ok_actions    = local.observer_alarm_actions
  tags          = var.tags
}

# The query takes the MIN over the labels and the two funders. The gauge is zero for a funder that the pool does not
# list, so a funder that was never appended, or was released, also fires.
resource "aws_cloudwatch_metric_alarm" "funder_ending" {
  alarm_name        = "zkmoney-l1-observer-funder-ending-${var.target}"
  alarm_description = "The FeePool stops serving a funder of a ClaimFPC in less than ${var.funder_ending_seconds} seconds: its activeUntil is near, it has not pulled for almost its idle timeout, or the pool does not list it. The funder_time_left gauge names the funder: fee_juice pays the fee juice and relay pays the relay balance. A funder that the pool stops serving pulls nothing, and that balance of the ClaimFPC then only falls. If the term ends, the FeePool owner appends a new term for the funder after the current one ends. If the funder is idle, call its deposit function so that it pulls."

  comparison_operator = "LessThanThreshold"
  threshold           = var.funder_ending_seconds
  evaluation_periods  = 1
  treat_missing_data  = "ignore"

  metric_query {
    id          = "time_left"
    expression  = local.observer_alarm_mi.funder_time_left
    period      = 300
    return_data = true
  }

  alarm_actions = local.observer_alarm_actions
  ok_actions    = local.observer_alarm_actions
  tags          = var.tags
}

# The gauge counts the expired requests that no refund has returned, so the alarm stays active until every one is
# refunded. The vault allows a refund one day after the request's last deadline.
resource "aws_cloudwatch_metric_alarm" "relay_request_expired" {
  alarm_name        = "zkmoney-l1-observer-relay-request-expired-${var.target}"
  alarm_description = "A relay request of a label's ClaimFPC passed its deadline and no relayer ran it. The L1 call of a user did not happen: a deposit is not swept, a withdrawal is not released, or a registration or record update is not written. The ledger still holds the request's max cost. First find the request in the observer log (event relay_request_expired, with the request's fields and its L2 transaction) and check why no relayer ran it: the call reverts, or L1 gas cost more than the request's price cap. The user sends the operation again from the wallet. One day after the deadline, call refund() on the vault with the logged fields and the outbox witness of the request's L2 transaction, which returns the cost to the ClaimFPC's remainder and clears this alarm."

  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  evaluation_periods  = 1
  treat_missing_data  = "ignore"

  metric_query {
    id          = "expired"
    expression  = local.observer_alarm_mi.relay_expired
    period      = 300
    return_data = true
  }

  alarm_actions = local.observer_alarm_actions
  ok_actions    = local.observer_alarm_actions
  tags          = var.tags
}

# A request expires only at its deadline, about a day after the wallet sends it. This alarm reports earlier that
# nobody runs a request. The gauge leaves out a request that waits for a proof, such as a withdrawal: the
# withdrawals-unclaimed alarm covers it from its proof.
resource "aws_cloudwatch_metric_alarm" "relay_request_stuck" {
  alarm_name        = "zkmoney-l1-observer-relay-request-stuck-${var.target}"
  alarm_description = "A relay request of a label's ClaimFPC that needs no proof has had no L1 receipt for longer than ${var.relay_request_stuck_seconds} seconds. A relayer runs such a request once its L2 block is proposed, so no relayer serves it: a deposit is not swept, or a registration, record update or passkey is not written. First check that relayers of aztec-relay run other requests (oxide.l1_observer.relay.request.count with state run). Then compare the L1 gas price at oxide.l1_observer.l1.base_fee_gwei with the price cap of the request, and simulate its call: a relayer does not run a call that reverts or pays less than its gas. The request expires at its deadline, and the expired alarm then reports it."

  comparison_operator = "GreaterThanThreshold"
  threshold           = var.relay_request_stuck_seconds
  evaluation_periods  = 1
  treat_missing_data  = "ignore"

  metric_query {
    id          = "oldest_age"
    expression  = local.observer_alarm_mi.relay_pending_age
    period      = 300
    return_data = true
  }

  alarm_actions = local.observer_alarm_actions
  ok_actions    = local.observer_alarm_actions
  tags          = var.tags
}

resource "aws_cloudwatch_metric_alarm" "migration_subsidy_low" {
  for_each = local.observer_token_alarm_mi

  alarm_name        = "zkmoney-l1-observer-migration-subsidy-low-${var.target}${local.observer_token_suffix[each.key]}"
  alarm_description = "The migration subsidies of a label hold less than ${var.migration_subsidy_low_tokens} tokens. It pays only the draining oxide-relayers, for the migrations of the wallets that still use them: when it runs out, such a migration needs a tip that pays the relayer. Find the label in oxide.l1_observer.migration.subsidy_balance and fund the MigrationSubsidy of its migration feature. Ignore this alarm after the last oxide-relayer stops and the owner defunds the subsidy."

  comparison_operator = "LessThanThreshold"
  threshold           = var.migration_subsidy_low_tokens
  evaluation_periods  = 1
  treat_missing_data  = "ignore"

  metric_query {
    id          = "balance"
    expression  = each.value.migration_subsidy
    period      = 300
    return_data = true
  }

  alarm_actions = local.observer_alarm_actions
  ok_actions    = local.observer_alarm_actions
  tags          = var.tags
}

resource "aws_cloudwatch_metric_alarm" "claim_fpc_fee_headroom" {
  alarm_name        = "zkmoney-l1-observer-claim-fpc-fee-headroom-${var.target}"
  alarm_description = "Sponsored zk.money transactions will fail soon: the padded L2 or DA fee is at least 90% of the ClaimFPC cap. Tell zk.money by hand to change the cap."

  comparison_operator = "LessThanOrEqualToThreshold"
  threshold           = 1 / 0.9
  evaluation_periods  = 1
  treat_missing_data  = "ignore"

  metric_query {
    id          = "headroom"
    expression  = local.observer_alarm_mi.fee_headroom
    period      = 300
    return_data = true
  }

  alarm_actions = local.observer_alarm_actions
  ok_actions    = local.observer_alarm_actions
  tags          = var.tags
}

resource "aws_cloudwatch_metric_alarm" "escrow_unexplained" {
  alarm_name        = "zkmoney-l1-observer-escrow-unexplained-${var.target}"
  alarm_description = "Funds left the portal outside a known operation. Treat this as a possible exploit: check the portal's L1 transactions in the window. A real drain also fires the escrow-drop alarm."

  comparison_operator = "LessThanThreshold"
  threshold           = 0
  evaluation_periods  = 1
  treat_missing_data  = "ignore"

  metric_query {
    id          = "unexplained"
    expression  = "SELECT MIN(\"oxide.l1_observer.portal.escrow_unexplained\") FROM SCHEMA(\"Oxide\", ${local.observer_dims_portal}) ${local.observer_where}"
    period      = 300
    return_data = true
  }

  alarm_actions = local.observer_alarm_actions
  ok_actions    = local.observer_alarm_actions
  tags          = var.tags
}

resource "aws_cloudwatch_metric_alarm" "withdrawal_unmatched" {
  alarm_name        = "zkmoney-l1-observer-withdrawal-unmatched-${var.target}"
  alarm_description = "An L1 withdrawal matches no L2 burn in the lookback, usually a late claim. Look for its burn on L2. If none exists, treat it as a possible exploit."

  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  evaluation_periods  = 1
  treat_missing_data  = "ignore"

  metric_query {
    id          = "unmatched"
    expression  = local.observer_alarm_mi.unmatched
    period      = 300
    return_data = true
  }

  tags = var.tags
}
