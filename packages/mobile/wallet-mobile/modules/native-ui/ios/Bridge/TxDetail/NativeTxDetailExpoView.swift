import ExpoModulesCore
import SwiftUI

struct NativeTxDetailStateDTO: Decodable {
    let kind: String
    var progress: Double? = nil
    var timeRemaining: String? = nil
}

struct NativeTxDetailStepDTO: Decodable {
    let label: String
    let status: String
    var trailing: String? = nil
}

/// U10: sibling cancel/speedup-leg row attached to the original tx detail.
struct NativeTxDetailLegDTO: Decodable {
    let id: String
    let leg: String
    let state: NativeTxDetailStateDTO
}

struct NativeTxDetailInfoRowDTO: Decodable {
    let label: String
    let value: String
    var opensExplorer: Bool? = nil
}

struct NativeTxDetailDTO: Decodable {
    let id: String
    let kind: String
    let counterparty: String
    let amountFormatted: String
    let createdOn: String
    let transactionId: String
    let state: NativeTxDetailStateDTO
    var steps: [NativeTxDetailStepDTO] = []
    /// U10: race-leg classification of this row. `'send'` (default) or
    /// `'cancel'`. Optional for back-compat — older JSON omits the field.
    var leg: String? = nil
    /// U7/R6 (Codex round-3): original-flow kind. `'send'` | `'withdraw'` |
    /// `'paylink-create'`. Drives kind-aware copy in `CancelConfirmSheet`,
    /// `TxRaceTerminalPill`, and `eligibilityMicrocopy`. Optional for
    /// back-compat — legacy rows default to `.send` on decode.
    var flowKind: String? = nil
    /// U10: whether to expose the Cancel affordance for this row.
    var canShowCancel: Bool? = nil
    /// U10: cancel-leg rows to render under the original.
    var legs: [NativeTxDetailLegDTO]? = nil
    /// U12: remediation state. Drives the Cancel button + disclosure
    /// sheet + terminal pill rendering.
    var remediation: NativeRowRemediationDTO? = nil
    /// U1+U5: synth-row identifying fields. `queueId` is stable across the
    /// synth → real-hash patch transition; the Swift side uses it for
    /// telemetry / debug only — the React layer owns the cancel router and
    /// the queueId-based reads.
    var queueId: String? = nil
    /// U1: wallet operation id; informational on the Swift side (the
    /// stage-feed wiring lives entirely in React).
    var operationId: String? = nil
    /// U3: high-level pill — `"pending" | "successful" | "failed" |
    /// "cancelled" | "replaced"`. Optional for back-compat with non
    /// async-send rows.
    var highLevelStatus: String? = nil
    var infoRows: [NativeTxDetailInfoRowDTO]? = nil
    var bottomAction: String? = nil
    var explorerUrl: String? = nil
}

/// U12 wire shape for `RowRemediationState`. Mirrors the
/// `useActivityRowRemediation` hook output exactly. All fields optional
/// for back-compat / partial states.
struct NativeRowRemediationDTO: Decodable {
    var inFlight: String? = nil  // 'cancel' | nil
    var provingPhase: String? = nil  // 'preparing' | 'submitting' | 'racing' | nil
    var terminal: NativeRowTerminalDTO? = nil
    var transitionalCopy: String? = nil
    var cancelFeeEstimate: String? = nil
    var originalStillPending: Bool? = nil
    /// U12-followup: replacement-leg tx hash. When the cancel race
    /// terminalized as `mined-as-replacement` this is the cancel tx that
    /// won — surfaced as a "Cancelled by Tx ID" row in the activity-row
    /// detail sheet's info table.
    var replacementTxHash: String? = nil
    /// cancel-ui round-1 SHOULD-FIX 3: precise eligibility flag from the
    /// `useActivityRowRemediation` hook. Distinct from the row-level
    /// `canShowCancel` (coarse visibility); this gates the eligibility
    /// microcopy under the button.
    var canCancel: Bool? = nil
}

/// Wire form for `TxRaceTerminalKind`. Decoded into the SwiftUI enum
/// in `toActivityTxDetail`.
struct NativeRowTerminalDTO: Decodable {
    let state: String
    /// 'send' | 'cancel' for state ∈ {minedAsReplacement,
    /// minedAsOriginal, alreadyMinedSkip}. Ignored otherwise.
    var leg: String? = nil
    /// U7/R6 (Codex round-3): original-flow kind passthrough so the terminal
    /// pill copy can read flow-aware. Decoded as the rawValue string of
    /// `ActivityTxFlowKind` ('send' | 'withdraw' | 'paylink-create').
    var flowKind: String? = nil
    /// `submit-rejected-other` | `submit-rejected-duplicate-nullifier-unknown`
    /// | `original-tx-expired` for state == 'submitError'.
    var reason: String? = nil
    /// URL to "View tx" for state == 'minedAsOriginal'. Optional.
    var viewTxLink: String? = nil
}

final class TxDetailViewModel: ObservableObject {
    @Published var detail: ActivityTxDetail? = nil
}

struct NativeTxDetailContentView: View {
    @ObservedObject var viewModel: TxDetailViewModel
    var onClose: () -> Void
    var onDelete: () -> Void
    var onRequestRowCancel: () -> Void = {}
    var onOpenExplorer: (String) -> Void

    var body: some View {
        if let detail = viewModel.detail {
            ActivityTransactionDetailSheet(
                detail: detail,
                onClose: onClose,
                onDelete: onDelete,
                onRequestRowCancel: onRequestRowCancel,
                onOpenExplorer: onOpenExplorer
            )
        } else {
            Color.clear
        }
    }
}

public final class NativeTxDetailExpoView: ExpoView {
    private var hostingController: UIHostingController<NativeTxDetailContentView>?
    let viewModel = TxDetailViewModel()

    let onClose = EventDispatcher()
    let onDelete = EventDispatcher()
    let onRequestRowCancel = EventDispatcher()
    let onOpenExplorer = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = NativeTxDetailContentView(
                viewModel: viewModel,
                onClose: { [weak self] in self?.onClose() },
                onDelete: { [weak self] in self?.onDelete() },
                onRequestRowCancel: { [weak self] in self?.onRequestRowCancel() },
                onOpenExplorer: { [weak self] url in self?.onOpenExplorer(["url": url]) }
            )
            let hc = UIHostingController(rootView: contentView)
            hc.view.backgroundColor = .clear
            hc.view.isUserInteractionEnabled = true
            addSubview(hc.view)
            hc.view.translatesAutoresizingMaskIntoConstraints = false
            NSLayoutConstraint.activate([
                hc.view.topAnchor.constraint(equalTo: topAnchor),
                hc.view.bottomAnchor.constraint(equalTo: bottomAnchor),
                hc.view.leadingAnchor.constraint(equalTo: leadingAnchor),
                hc.view.trailingAnchor.constraint(equalTo: trailingAnchor),
            ])
            hostingController = hc

            if let parentVC = self.parentViewController {
                parentVC.addChild(hc)
                hc.didMove(toParent: parentVC)
            }
        }
    }

    static func decode(_ json: String?) -> ActivityTxDetail? {
        guard let json, let data = json.data(using: .utf8), !json.isEmpty else { return nil }
        do {
            let dto = try JSONDecoder().decode(NativeTxDetailDTO.self, from: data)
            return toActivityTxDetail(dto)
        } catch {
            print("[NativeTxDetail] Failed to decode detail: \(error)")
            return nil
        }
    }

    private static func toActivityTxDetail(_ dto: NativeTxDetailDTO) -> ActivityTxDetail {
        let kind: ActivityTxKind = {
            switch dto.kind {
            case "deposit": return .deposit
            case "withdrawal": return .withdrawal
            case "transferSent": return .transferSent
            case "transferReceived": return .transferReceived
            default: return .transferSent
            }
        }()

        let state = decodeState(dto.state)

        let steps: [ActivityTxStep] = dto.steps.map { stepDTO in
            let status: ActivityTxStepStatus = {
                switch stepDTO.status {
                case "done": return .done
                case "active": return .active
                default: return .upcoming
                }
            }()
            return ActivityTxStep(label: stepDTO.label, status: status, trailing: stepDTO.trailing)
        }

        let leg: ActivityTxLegKind = {
            switch dto.leg {
            case "cancel": return .cancel
            default: return .send
            }
        }()

        let legs: [ActivityTxLegRow] = (dto.legs ?? []).map { legDTO in
            let legKind: ActivityTxLegKind = {
                switch legDTO.leg {
                case "cancel": return .cancel
                default: return .send
                }
            }()
            return ActivityTxLegRow(
                id: legDTO.id,
                leg: legKind,
                state: decodeState(legDTO.state)
            )
        }

        let infoRows = dto.infoRows?.map { rowDTO in
            ActivityTxInfoRow(
                label: rowDTO.label,
                value: rowDTO.value,
                opensExplorer: rowDTO.opensExplorer ?? false
            )
        }

        let bottomAction: ActivityTxBottomAction? = {
            switch dto.bottomAction {
            case "delete": return .delete
            case "none": return .none
            case "viewOnEtherscan": return .viewOnEtherscan
            default: return nil
            }
        }()

        // Codex round-3 MUST-FIX (U7/R6): decode `flowKind`. Default to
        // `.send` for legacy rows that omit the field — preserves the
        // pre-U7 copy semantics unchanged.
        let flowKind: ActivityTxFlowKind = dto.flowKind.flatMap(ActivityTxFlowKind.init(rawValue:)) ?? .send

        return ActivityTxDetail(
            id: dto.id,
            kind: kind,
            counterparty: dto.counterparty,
            amount: dto.amountFormatted,
            createdOn: dto.createdOn,
            transactionId: dto.transactionId,
            state: state,
            steps: steps,
            infoRowsOverride: infoRows,
            bottomAction: bottomAction,
            explorerUrl: dto.explorerUrl,
            leg: leg,
            flowKind: flowKind,
            canShowCancel: dto.canShowCancel ?? false,
            legs: legs,
            remediation: dto.remediation.flatMap(toRemediationState),
            highLevelStatus: dto.highLevelStatus.flatMap(ActivityTxHighLevelStatus.init(rawValue:))
        )
    }

    private static func toRemediationState(_ dto: NativeRowRemediationDTO) -> RowRemediationState {
        let inFlight: ActivityTxLegKind? = {
            switch dto.inFlight {
            case "cancel": return .cancel
            default: return nil
            }
        }()
        let phase: ProvingPhase? = dto.provingPhase.flatMap(ProvingPhase.init(rawValue:))
        return RowRemediationState(
            inFlight: inFlight,
            provingPhase: phase,
            terminalKind: dto.terminal.flatMap(toTerminalKind),
            transitionalCopy: dto.transitionalCopy,
            cancelFeeEstimate: dto.cancelFeeEstimate ?? "—",
            originalStillPending: dto.originalStillPending ?? false,
            replacementTxHash: dto.replacementTxHash,
            canCancel: dto.canCancel ?? false
        )
    }

    private static func toTerminalKind(_ dto: NativeRowTerminalDTO) -> TxRaceTerminalKind? {
        let leg: ActivityTxLegKind = {
            switch dto.leg {
            case "cancel": return .cancel
            default: return .send
            }
        }()
        // Codex round-3 MUST-FIX (U7/R6): decode flowKind for kind-aware copy.
        // Default to `.send` when omitted (legacy + send-flow rows).
        let flow: ActivityTxFlowKind = dto.flowKind.flatMap(ActivityTxFlowKind.init(rawValue:)) ?? .send
        switch dto.state {
        case "cancelledLocal":
            return .cancelledLocal
        case "minedAsReplacement":
            return .minedAsReplacement(kind: leg, flow: flow)
        case "minedAsOriginal":
            return .minedAsOriginal(kind: leg, flow: flow, viewTxLink: dto.viewTxLink.flatMap(URL.init(string:)))
        case "alreadyMinedSkip":
            return .alreadyMinedSkip(kind: leg, flow: flow)
        case "bothFailed":
            return .bothFailed
        case "submitError":
            return .submitError(reason: dto.reason.flatMap(TxRaceErrorReasonString.init(rawValue:)))
        case "stillPending":
            return .stillPending
        default:
            return nil
        }
    }

    private static func decodeState(_ dto: NativeTxDetailStateDTO) -> ActivityTxState {
        switch dto.kind {
        case "pending":
            return .pending(
                progress: dto.progress ?? 0,
                timeRemaining: dto.timeRemaining ?? ""
            )
        case "cancelled":
            return .cancelled
        case "replaced":
            return .replaced
        case "awaitingClaim":
            return .awaitingClaim
        default:
            return .completed
        }
    }
}
