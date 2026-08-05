import type {
  ConnectedAccount,
  DepositAsset,
  L2Account,
  Environment,
  EnvironmentEndpoints,
  EnvironmentId,
  FlowPlan,
  ItemLifecycle,
  Manifest,
  NoteBalanceAsset,
  PaylinkAsset,
  RecoveryAction,
  ScanProgress,
  ScanResult,
  SubmissionMode,
  WithdrawalAsset,
} from "../domain"

/**
 * The IoC seams of the app. Everything below is currently implemented by the Mock* classes in
 * ./mock; real implementations slot into createServices() without touching any consumer.
 */

/** Performs connect ceremonies; the resulting account is held by SessionProvider. */
export interface ConnectService {
  connectWithPasskey(): Promise<ConnectedAccount>
  importMasterSecret(payload: string): Promise<ConnectedAccount>
}

export interface ManifestService {
  load(): Promise<Manifest>
  environments(): Environment[]
  environment(id: EnvironmentId): Environment | undefined
  getOverrides(envId: EnvironmentId): Partial<EnvironmentEndpoints>
  setOverride(envId: EnvironmentId, patch: Partial<EnvironmentEndpoints>): void
}

export interface ScanService {
  scan(opts?: { deep?: boolean; onProgress?: (p: ScanProgress) => void }): Promise<ScanResult>
  /** Rebuilt from current state on every call; null until a scan has run this session. */
  lastResult(): ScanResult | null
}

export interface DepositsService {
  list(): Promise<DepositAsset[]>
  get(id: string): Promise<DepositAsset | null>
}

export interface WithdrawalsService {
  list(): Promise<WithdrawalAsset[]>
  get(id: string): Promise<WithdrawalAsset | null>
}

export interface BalancesService {
  /** What note discovery on this environment will need; shown before any sync starts. */
  syncRequirements(envId: EnvironmentId): { needsSnapshot: boolean; estimate: string }
  list(): Promise<NoteBalanceAsset[]>
  get(id: string): Promise<NoteBalanceAsset | null>
}

export interface AccountsService {
  /** Every L2 account address the connected MSK derives, per rollup and account contract version. */
  list(): Promise<L2Account[]>
}

export interface PaylinksService {
  list(): Promise<PaylinkAsset[]>
  /** Paste-a-link triage: the fragment carries the minimal input set, status is instant. */
  triage(fragment: string): Promise<PaylinkAsset>
}

/** Powers the shared 4-step flow template (prepare, review, sign, track). */
export interface SubmissionService {
  prepare(action: RecoveryAction): Promise<FlowPlan>
  authorize(action: RecoveryAction): Promise<void>
  submit(action: RecoveryAction, mode: SubmissionMode): Promise<{ txRef: string }>
  /** Subscribes to post-submit progress; returns an unsubscribe. */
  track(action: RecoveryAction, onUpdate: (state: ItemLifecycle, note?: string) => void): () => void
}

export interface SubmissionWallet {
  type: "bootstrap-eoa" | "injected"
  address: string
}

export interface SubmissionWalletService {
  current(): SubmissionWallet
  useInjected(): Promise<void>
  useBootstrap(): void
}

export interface DiagnosticsService {
  /** Downloads a privacy-scrubbed JSON bundle for handing to support. */
  exportBundle(context: Record<string, unknown>): void
}

export interface AppServices {
  connect: ConnectService
  manifest: ManifestService
  scan: ScanService
  deposits: DepositsService
  withdrawals: WithdrawalsService
  balances: BalancesService
  paylinks: PaylinksService
  accounts: AccountsService
  submission: SubmissionService
  submissionWallet: SubmissionWalletService
  diagnostics: DiagnosticsService
}
