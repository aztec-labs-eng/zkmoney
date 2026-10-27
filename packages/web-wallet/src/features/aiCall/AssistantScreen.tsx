import { useEffect, useMemo, useState } from "react"
import { formatUnits, getAddress, isAddress, parseUnits, type Address } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useContractServiceContext,
} from "@obsidion/front-core"
import { GradientText, PrimaryGradientButton } from "@obsidion/web-ds"
import type { CallProposal } from "@oxide/experiments/ai_call/planner.js"
import { shortAddr } from "../../ui/format"
import { useBack } from "../../ui/hooks"
import { PageModal } from "../../ui/Modal"
import { useScreenedAddress } from "../../ui/screening"
import { Warning } from "../../ui/Warning"
import { useWithdrawals } from "../withdraw/useWithdrawals"
import type { WithdrawStage } from "../withdraw/withdrawGateway"
import {
  aiCallSetup,
  claimFallback,
  LLM_ENDPOINT,
  findRedepositTx,
  readAiCallOutcome,
  submitAiCall,
  type AiCallOutcome,
  type AiCallSetup,
} from "./aiCallGateway"
import {
  ANY_VAULT,
  llmPlanner,
  parseRequest,
  planAndVerify,
  plannerErrorCopy,
  replyContent,
  type ConfirmedInputs,
  type PlanResult,
} from "./aiCallPlan"
import { aiCallStore, type AiCallEntry } from "./aiCallStore"
import "./aiCall.css"

const EXAMPLE = "withdraw 50 DAI and swap it to USDC to 0x70997970C51812dc3A010C7d01b50e0d17dc79C8"

type Step =
  | { kind: "compose" }
  | { kind: "planning" }
  | { kind: "review"; inputs: ConfirmedInputs; result: PlanResult; raw?: string }
  | { kind: "working"; stage: WithdrawStage }

const STAGE_COPY: Record<WithdrawStage, string> = {
  building: "Building the withdrawal…",
  proving: "Proving the withdrawal in your browser…",
  submitting: "Sending the withdrawal…",
}

function units(value: bigint, symbol: string, decimals = DEFAULT_DECIMALS): string {
  return `${formatUnits(value, decimals)} ${symbol}`
}

/**
 * The assistant sheet over the withdraw method step: a plain-language request becomes a
 * withdraw-and-execute call through oxide's `CallExecutor`. The model proposes; the verifier and
 * the executor's on-chain output check decide.
 */
export function AssistantScreen() {
  const close = useBack("/withdraw")
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { contractService } = useContractServiceContext()

  const [setup, setSetup] = useState<AiCallSetup>()
  const [setupError, setSetupError] = useState<string>()
  const [step, setStep] = useState<Step>({ kind: "compose" })
  const [error, setError] = useState<string>()

  const [request, setRequest] = useState(EXAMPLE)
  const [amount, setAmount] = useState("")
  const [output, setOutput] = useState("USDC")
  const [recipient, setRecipient] = useState("")
  const [contract, setContract] = useState("")

  const recipientAddress = isAddress(recipient.trim()) ? getAddress(recipient.trim()) : null
  const screened = useScreenedAddress(recipientAddress, "withdraw", { debounceMs: 300 })

  useEffect(() => {
    if (!obsidionAccount) return
    aiCallSetup({ account: obsidionAccount }).then(setSetup, (err) =>
      setSetupError(err instanceof Error ? err.message : String(err)),
    )
  }, [obsidionAccount])

  const outputs = useMemo(
    () => setup?.environment.registry.tokens.filter((t) => t.symbol !== "DAI") ?? [],
    [setup],
  )
  const outputChoices = useMemo(
    () => [...outputs.map((t) => t.symbol), ...(setup?.demo.vaults?.length ? [ANY_VAULT] : [])],
    [outputs, setup],
  )

  // The request prefills the fields; the user confirms or edits each one before the plan.
  useEffect(() => {
    const parsed = parseRequest(request, outputChoices)
    if (parsed.amount) setAmount(parsed.amount)
    if (parsed.outputSymbol) setOutput(parsed.outputSymbol)
    if (parsed.recipient) setRecipient(parsed.recipient)
    setContract(parsed.contract ?? "")
  }, [request, outputChoices])

  const deps =
    obsidionWallet && obsidionAccount && tokenService && contractService
      ? {
          wallet: obsidionWallet,
          account: obsidionAccount,
          tokenService,
          contractService,
          screener: screened.screener,
        }
      : undefined

  const plan = async () => {
    if (!setup || !recipientAddress) return
    setError(undefined)
    let amountAtomic: bigint
    try {
      amountAtomic = parseUnits(amount.trim(), DEFAULT_DECIMALS)
    } catch {
      setError("Enter the DAI amount to withdraw.")
      return
    }
    const token = output === ANY_VAULT ? ANY_VAULT : outputs.find((t) => t.symbol === output)
    if (!token) return
    const named = contract.trim()
    if (named && !isAddress(named)) {
      setError("The contract is not an Ethereum address.")
      return
    }
    const inputs: ConfirmedInputs = {
      request,
      amount: amountAtomic,
      output: token,
      recipient: recipientAddress,
      contract: named ? getAddress(named) : undefined,
    }
    let raw: string | undefined
    const planner = llmPlanner(LLM_ENDPOINT, (body) => (raw = body))
    setStep({ kind: "planning" })
    try {
      const result = await planAndVerify(inputs, { ...setup.environment, planner })
      if (result.error) {
        setError(result.error)
        setStep({ kind: "compose" })
        return
      }
      setStep({ kind: "review", inputs, result, raw })
    } catch (err) {
      setError(plannerErrorCopy(err, LLM_ENDPOINT))
      setStep({ kind: "compose" })
    }
  }

  const confirm = async (inputs: ConfirmedInputs, result: PlanResult) => {
    const payload = result.verdict?.payload
    if (!deps || !setup || !payload) return
    setError(undefined)
    setStep({ kind: "working", stage: "building" })
    try {
      await submitAiCall(
        deps,
        {
          request: inputs.request,
          amount: inputs.amount,
          executorAmount: result.executorAmount,
          payload,
          executor: setup.environment.executor,
          tier: result.verdict?.tier,
          outputSymbol: result.output?.symbol ?? "",
          outputDecimals: result.output?.decimals ?? DEFAULT_DECIMALS,
          fallbackSalt: setup.fallbackSalt,
        },
        (stage) => setStep({ kind: "working", stage }),
      )
      // A new plan needs a new fallback commitment.
      setSetup(await aiCallSetup({ account: deps.account }))
      setStep({ kind: "compose" })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setStep({ kind: "compose" })
    }
  }

  const footer =
    step.kind === "review" ? (
      <div className="ww-aicall__actions">
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-aicall__secondary"
          onClick={() => setStep({ kind: "compose" })}
        >
          Back
        </button>
        <PrimaryGradientButton
          title={step.result.verdict?.approved ? "Confirm and withdraw" : "Refused"}
          isDisabled={!step.result.verdict?.approved || !deps || !screened.cleared}
          onClick={() => void confirm(step.inputs, step.result)}
          style={{ flex: 1, height: 48 }}
        />
      </div>
    ) : step.kind === "compose" ? (
      <PrimaryGradientButton
        title="Plan with the assistant"
        isDisabled={!setup || !recipientAddress || !screened.cleared || !amount.trim()}
        onClick={() => void plan()}
        style={{ width: "100%", height: 48 }}
      />
    ) : undefined

  return (
    <PageModal title="Withdraw with the assistant" onClose={close} footer={footer}>
      <div className="ww-aicall">
        {setupError && (
          <Warning title="The assistant is not available here" tone="error" role="alert">
            <p>{setupError}</p>
          </Warning>
        )}
        {error && <Warning title={error} tone="error" role="alert" />}
        {step.kind === "compose" && (
          <Compose
            request={request}
            setRequest={setRequest}
            amount={amount}
            setAmount={setAmount}
            output={output}
            setOutput={setOutput}
            outputs={outputChoices}
            recipient={recipient}
            setRecipient={setRecipient}
            contract={contract}
            setContract={setContract}
            recipientInvalid={!!recipient.trim() && !recipientAddress}
          />
        )}
        {step.kind === "planning" && (
          <p className="ww-aicall__busy" role="status">
            {LLM_ENDPOINT.model} is planning the call. A local model can take a minute…
          </p>
        )}
        {step.kind === "review" && setup && (
          <Review inputs={step.inputs} result={step.result} raw={step.raw} setup={setup} />
        )}
        {step.kind === "working" && (
          <p className="ww-aicall__busy" role="status">
            {STAGE_COPY[step.stage]}
          </p>
        )}
        {deps && setup && <History setup={setup} deps={deps} />}
      </div>
    </PageModal>
  )
}

function Compose(props: {
  request: string
  setRequest: (v: string) => void
  amount: string
  setAmount: (v: string) => void
  output: string
  setOutput: (v: string) => void
  outputs: string[]
  recipient: string
  setRecipient: (v: string) => void
  contract: string
  setContract: (v: string) => void
  recipientInvalid: boolean
}) {
  return (
    <div className="ww-fund__fields">
      <small className="ww-aicall__lead">
        Say what to do with withdrawn DAI. A local model proposes one L1 call. The wallet checks it,
        and the withdrawal enforces the result on chain.
      </small>
      <label className="ww-withdraw__field">
        <span>Request</span>
        <textarea
          className="ww-aicall__request"
          aria-label="Request"
          rows={3}
          value={props.request}
          onChange={(e) => props.setRequest(e.target.value)}
        />
      </label>
      <label className="ww-withdraw__field">
        <span>DAI to withdraw</span>
        <span className="ww-withdraw__box">
          <input
            aria-label="DAI to withdraw"
            inputMode="decimal"
            value={props.amount}
            onChange={(e) => props.setAmount(e.target.value)}
          />
        </span>
      </label>
      <div className="ww-withdraw__field">
        <span>Receive</span>
        <div className="ww-aicall__chips" role="radiogroup" aria-label="Receive">
          {props.outputs.map((symbol) => (
            <button
              key={symbol}
              type="button"
              role="radio"
              aria-checked={symbol === props.output}
              className={
                "zkm-btn-reset zkm-pressable zkm-amount-chip zkm-amount-chip--flat" +
                (symbol === props.output ? " zkm-amount-chip--selected" : "")
              }
              onClick={() => props.setOutput(symbol)}
            >
              {symbol}
            </button>
          ))}
        </div>
      </div>
      <label className="ww-withdraw__field">
        <span>Your L1 address (receives the output)</span>
        <span className="ww-withdraw__box">
          <input
            aria-label="Your L1 address"
            spellCheck={false}
            placeholder="0x…"
            value={props.recipient}
            onChange={(e) => props.setRecipient(e.target.value)}
          />
        </span>
      </label>
      {props.recipientInvalid && (
        <span className="ww-pay__error">That isn't an Ethereum address.</span>
      )}
      <label className="ww-withdraw__field">
        <span>Contract to use (optional, for a contract the wallet does not curate)</span>
        <span className="ww-withdraw__box">
          <input
            aria-label="Contract to use"
            spellCheck={false}
            placeholder="0x… (empty: curated protocols only)"
            value={props.contract}
            onChange={(e) => props.setContract(e.target.value)}
          />
        </span>
      </label>
    </div>
  )
}

const TIER_COPY: Record<string, string> = {
  A: "Tier A: curated protocol",
  B: "Tier B: unverified contract",
  C: "Tier C: refused, the outcome cannot be checked",
}

function Review({
  inputs,
  result,
  raw,
  setup,
}: {
  inputs: ConfirmedInputs
  result: PlanResult
  raw?: string
  setup: AiCallSetup
}) {
  const { verdict, proposal } = result
  const env = setup.environment
  const payload = verdict?.payload
  const check = payload?.outputChecks[0]
  const simulation = verdict?.simulation
  const reply = raw ? replyContent(raw) : {}
  const callLines =
    verdict?.review.filter((l) => l.startsWith("Function") || l.startsWith("  ")) ?? []
  const warnings = verdict?.review.filter((l) => l.startsWith("WARNING")) ?? []
  const token = result.output
  const symbol = token?.symbol ?? (inputs.output === ANY_VAULT ? ANY_VAULT : inputs.output.symbol)
  const worth = (value: bigint | undefined) =>
    value === undefined ? "" : ` (worth about ${units(value, "DAI")})`

  return (
    <div className="ww-fund__fields">
      {verdict?.approved ? (
        <Warning title="The verifier approves this call" tone="success" />
      ) : (
        <Warning title="The verifier refuses this call" tone="error" role="alert">
          {verdict?.problems.map((p) => (
            <p key={p}>{p}</p>
          ))}
        </Warning>
      )}
      {warnings.map((w) => (
        <Warning key={w} title="Unverified contract" tone="warning" role="alert">
          <p>{w.replace(/^WARNING: /, "")}</p>
        </Warning>
      ))}
      <section className="ww-aicall__card">
        <h3>Call</h3>
        <Fact label="Tier" value={verdict?.tier ? TIER_COPY[verdict.tier] : "not resolved"} />
        <Fact
          label="Target"
          value={payload ? shortAddr(payload.target) : proposal?.protocol ?? "—"}
        />
        <pre className="ww-aicall__pre">{callLines.join("\n") || "No call was encoded."}</pre>
      </section>
      <section className="ww-aicall__card">
        <h3>Outcome check (enforced on chain)</h3>
        <Fact label="Token" value={token ? `${symbol} ${shortAddr(token.address)}` : symbol} />
        <Fact label="Recipient" value={shortAddr(inputs.recipient)} />
        <Fact
          label="Minimum"
          value={
            check
              ? units(check.minDelta, symbol, token?.decimals) + worth(result.outputValue?.min)
              : "—"
          }
        />
      </section>
      <section className="ww-aicall__card">
        <h3>Simulation (advice only)</h3>
        <Fact
          label="Result"
          value={simulation ? `${simulation.status}: ${simulation.detail}` : "not run"}
        />
        {simulation?.deltas[0] !== undefined && (
          <Fact
            label="You would get"
            value={
              units(simulation.deltas[0], symbol, token?.decimals) +
              worth(result.outputValue?.simulated)
            }
          />
        )}
        {simulation?.spent !== undefined && (
          <Fact label="Spent" value={units(simulation.spent, "DAI")} />
        )}
        {simulation?.gasUsed !== undefined && (
          <Fact label="Gas" value={simulation.gasUsed.toString()} />
        )}
      </section>
      <section className="ww-aicall__card">
        <h3>Fees</h3>
        <Fact label="Withdrawal" value={units(inputs.amount, "DAI")} />
        <Fact label="Relayer tip" value={units(env.relayerTip, "DAI")} />
        <Fact label="Fallback relayer tip" value={units(env.fallbackRelayerTip, "DAI")} />
        <Fact
          label="Returns on fallback"
          value={units(result.executorAmount - env.fallbackRelayerTip, "DAI")}
        />
      </section>
      <details className="ww-aicall__card">
        <summary>What the model proposed (untrusted)</summary>
        <pre className="ww-aicall__pre">
          {proposal ? JSON.stringify(proposal as CallProposal, null, 2) : "—"}
        </pre>
        {reply.reasoning && (
          <>
            <h4>Model reasoning</h4>
            <pre className="ww-aicall__pre">{reply.reasoning}</pre>
          </>
        )}
        <h4>Raw reply</h4>
        <pre className="ww-aicall__pre">{reply.content ?? raw ?? "—"}</pre>
      </details>
      <details className="ww-aicall__card">
        <summary>What the code decided</summary>
        <pre className="ww-aicall__pre">
          {[
            ...(verdict?.review ?? []),
            ...(verdict?.problems ?? []).map((p) => `REFUSED: ${p}`),
          ].join("\n")}
        </pre>
      </details>
    </div>
  )
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="ww-sheet__fact">
      <span>{label}</span>
      <b>{value}</b>
    </div>
  )
}

function useAiCallEntries(): AiCallEntry[] {
  const [entries, setEntries] = useState<AiCallEntry[]>([])
  useEffect(() => {
    let live = true
    const load = () =>
      void aiCallStore.list().then(
        (list) => live && setEntries(list),
        () => {},
      )
    load()
    const unsubscribe = aiCallStore.subscribe(load)
    return () => {
      live = false
      unsubscribe()
    }
  }, [])
  return entries
}

function History({
  setup,
  deps,
}: {
  setup: AiCallSetup
  deps: Parameters<typeof claimFallback>[0]
}) {
  const entries = useAiCallEntries()
  const { records } = useWithdrawals()
  if (entries.length === 0) return null
  return (
    <section className="ww-fund__fields">
      <GradientText size={16} weight={700}>
        Assistant withdrawals
      </GradientText>
      {entries.map((entry) => (
        <EntryStatus
          key={entry.operationId}
          entry={entry}
          record={records.find((r) => r.operationId === entry.operationId)}
          setup={setup}
          deps={deps}
        />
      ))}
    </section>
  )
}

const PHASE_COPY: Record<string, string> = {
  submitting: "Submitting on L2",
  l2_mined: "Mined on L2",
  awaiting_proven: "Waiting for the L2 proof",
  finalizing_l1: "Waiting for the relayer on L1",
  done: "Settled on L1",
  failed: "Failed",
}

function EntryStatus({
  entry,
  record,
  setup,
  deps,
}: {
  entry: AiCallEntry
  record?: { phase: string; l1TxHash?: `0x${string}`; error?: string }
  setup: AiCallSetup
  deps: Parameters<typeof claimFallback>[0]
}) {
  const [outcome, setOutcome] = useState<AiCallOutcome>()
  const [claim, setClaim] = useState<string>()
  const l1TxHash = record?.l1TxHash
  const released = record?.phase === "done"
  useEffect(() => {
    if (!l1TxHash && !released) return
    void (async () => {
      // The tracker can finish a release without its transaction hash. A redeposit still names the transaction.
      const txHash =
        l1TxHash ?? (await findRedepositTx(setup.l1, setup.portal, entry.fallbackCommitment))
      if (txHash) {
        setOutcome(
          await readAiCallOutcome(setup.l1, entry.executor, txHash, entry.fallbackCommitment),
        )
      }
    })().catch(() => {})
  }, [l1TxHash, released, setup, entry.executor, entry.fallbackCommitment])

  const doClaim = async (deposit: { index: bigint; amount: bigint }) => {
    setClaim("Claiming…")
    try {
      await claimFallback(deps, entry, deposit)
      setClaim("Claimed. Your balance updates on the next sync.")
    } catch (err) {
      setClaim(
        `Not claimable yet (${err instanceof Error ? err.message.slice(0, 120) : String(err)}). ` +
          "The redeposit needs a few L2 blocks. Try again shortly.",
      )
    }
  }

  return (
    <div className="ww-aicall__card">
      <Fact
        label={entry.summary}
        value={record ? PHASE_COPY[record.phase] ?? record.phase : "Not sent"}
      />
      <Fact label="Tier" value={entry.tier ?? "—"} />
      <Fact
        label="Minimum"
        value={units(BigInt(entry.minOut), entry.outputSymbol, entry.outputDecimals)}
      />
      {record?.error && <span className="ww-pay__error">{record.error}</span>}
      {outcome?.kind === "settled" && (
        <Warning
          title={`The call settled. ${shortAddr(entry.recipient as Address)} got at least ${units(
            BigInt(entry.minOut),
            entry.outputSymbol,
            entry.outputDecimals,
          )}.`}
          tone="success"
        >
          {outcome.deposit && (
            <p>
              {units(outcome.deposit.amount, "DAI")} that the call did not spend went back into the
              portal under your fallback commitment.
            </p>
          )}
        </Warning>
      )}
      {outcome?.kind === "fell-back" && (
        <Warning
          title="The output check failed, so the funds fell back"
          tone="warning"
          role="alert"
        >
          <p>
            Reason: {outcome.reason}
            {outcome.detail ? ` (${outcome.detail})` : ""}.
          </p>
          <p>
            {outcome.deposit
              ? `${units(
                  outcome.deposit.amount,
                  "DAI",
                )} went back into the portal under your fallback commitment.`
              : "The fallback paid your L1 address."}
          </p>
        </Warning>
      )}
      {outcome?.deposit && !entry.claimed && (
        <PrimaryGradientButton
          title="Claim the returned DAI"
          onClick={() => void doClaim(outcome.deposit!)}
          style={{ width: "100%", height: 40 }}
        />
      )}
      {claim && <small>{claim}</small>}
    </div>
  )
}
