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

/// sibling cancel/speedup-leg row attached to the original tx detail.
struct NativeTxDetailLegDTO: Decodable {
    let id: String
    let leg: String
    let state: NativeTxDetailStateDTO
}

struct NativeTxDetailInfoRowDTO: Decodable {
    let label: String
    let value: String
    var opensExplorer: Bool? = nil
    var url: String? = nil
}

/// Wire shape for `NativeSendFundsLinkSuccessDetail`. Decoded into the
/// SwiftUI `ActivityTxPaylinkInfo` in `toActivityTxDetail`. Only the
/// fields the share sheet renders are surfaced — `amountFormatted` /
/// `counterparty` / `createdOn` are already on the parent DTO and would
/// be redundant here.
struct NativePaylinkInfoDTO: Decodable {
    let claimURL: String
    let claimURLSuffix: String
    let claimMethod: String
    let claimableBy: String
    let createdOn: String
    let expirationStatus: String
    /// Coarse claim-lifecycle state for the status pill ("awaitingClaim" |
    /// "claimed" | "refunded" | "expired"); decoded leniently.
    var paylinkStatus: String? = nil
    /// Creator-side refund eligibility (synchronous cheap-field check on the
    /// React side). Drives the enabled/disabled "Reclaim funds" CTA.
    var refundEligible: Bool? = nil
    var refundLabel: String? = nil
    var refundDisabledReason: String? = nil
}

struct NativeTxDetailDTO: Decodable {
    let id: String
    let kind: String
    let counterparty: String
    let amountFormatted: String
    let createdOn: String
    let transactionId: String
    let state: NativeTxDetailStateDTO
    var steps: [NativeTxDetailStepDTO]? = nil
    /// `'cancel'`. Optional for back-compat — older JSON omits the field.
    var leg: String? = nil
    /// `'send'` | `'withdraw'` |
    /// `'paylink-create'`. Drives kind-aware copy in `CancelConfirmSheet`,
    /// `TxRaceTerminalPill`, and `eligibilityMicrocopy`. Optional for
    /// back-compat — legacy rows default to `.send` on decode.
    var flowKind: String? = nil
    /// whether to expose the Cancel affordance for this row.
    var canShowCancel: Bool? = nil
    /// when true, auto-present the cancel confirmation on appear (sheet opened
    /// via the card-level Cancel button).
    var autoPresentCancel: Bool? = nil
    /// cancel-leg rows to render under the original.
    var legs: [NativeTxDetailLegDTO]? = nil
    /// remediation state. Drives the Cancel button + disclosure
    /// sheet + terminal pill rendering.
    var remediation: NativeRowRemediationDTO? = nil
    /// synth-row identifying fields. `queueId` is stable across the
    /// synth → real-hash patch transition; the Swift side uses it for
    /// telemetry / debug only — the React layer owns the cancel router and
    /// the queueId-based reads.
    var queueId: String? = nil
    /// wallet operation id; informational on the Swift side (the
    /// stage-feed wiring lives entirely in React).
    var operationId: String? = nil
    /// high-level pill — `"pending" | "successful" | "failed" |
    /// "cancelled" | "replaced"`. Optional for back-compat with non
    /// async-send rows.
    var highLevelStatus: String? = nil
    var infoRows: [NativeTxDetailInfoRowDTO]? = nil
    var bottomAction: String? = nil
    var explorerUrl: String? = nil
    /// Populated when `kind == "paylink"`. Decoded into
    /// `ActivityTxPaylinkInfo` and attached to `ActivityTxDetail.paylink`
    /// so `ActivityTransactionDetailSheet` renders the share section.
    var paylink: NativePaylinkInfoDTO? = nil
    /// Contact identity attached to this row. Populated by the React layer
    /// when the row's counterparty resolves to a saved contact. Decoded into
    /// `ActivityTxDetail.contact`; powers the contact-identity hero and the
    /// inline `ContactProfileSheet`.
    var contact: ContactPayloadDTO? = nil
}

/// Wire shape for `RowRemediationState`. Mirrors the
/// `useActivityRowRemediation` hook output exactly. All fields optional
/// for back-compat / partial states.
struct NativeRowRemediationDTO: Decodable {
    var inFlight: String? = nil  // 'cancel' | nil
    var provingPhase: String? = nil  // 'preparing' | 'submitting' | 'racing' | nil
    var terminal: NativeRowTerminalDTO? = nil
    var transitionalCopy: String? = nil
    var cancelFeeEstimate: String? = nil
    var originalStillPending: Bool? = nil
    /// Replacement-leg tx hash. When the cancel race
    /// terminalized as `mined-as-replacement` this is the cancel tx that
    /// won — surfaced as a "Cancelled by Tx ID" row in the activity-row
    /// detail sheet's info table.
    var replacementTxHash: String? = nil
    /// Precise eligibility flag from the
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
    /// original-flow kind passthrough so the terminal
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
    var onRequestRowCancel: () -> Void = {}
    var onOpenExplorer: (String) -> Void
    var onCopyLink: () -> Void = {}
    var onShareLink: () -> Void = {}
    var onRefund: () -> Void = {}
    var onShowContact: () -> Void = {}
    var onCancelReclaim: () -> Void = {}

    var body: some View {
        if let detail = viewModel.detail {
            ActivityTransactionDetailSheet(
                detail: detail,
                onClose: onClose,
                onCopyLink: onCopyLink,
                onShareLink: onShareLink,
                // One sheet slot, two RN events: the live refund flow listens on
                // `onRefund`; the dormant PaylinkRefundController on `onCancelReclaim`.
                // Consumers subscribe to exactly one, so firing both is safe.
                onCancelReclaim: { onRefund(); onCancelReclaim() },
                onRequestRowCancel: onRequestRowCancel,
                onOpenExplorer: onOpenExplorer,
                onShowContact: onShowContact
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
    let onRequestRowCancel = EventDispatcher()
    let onOpenExplorer = EventDispatcher()
    let onCopyLink = EventDispatcher()
    let onShareLink = EventDispatcher()
    let onRefund = EventDispatcher()
    let onShowContact = EventDispatcher()
    let onCancelReclaim = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = NativeTxDetailContentView(
                viewModel: viewModel,
                onClose: { [weak self] in self?.onClose() },
                onRequestRowCancel: { [weak self] in self?.onRequestRowCancel() },
                onOpenExplorer: { [weak self] url in self?.onOpenExplorer(["url": url]) },
                onCopyLink: { [weak self] in self?.onCopyLink() },
                onShareLink: { [weak self] in self?.onShareLink() },
                onRefund: { [weak self] in self?.onRefund() },
                onShowContact: { [weak self] in self?.onShowContact() },
                onCancelReclaim: { [weak self] in self?.onCancelReclaim() }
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
            case "paylink": return .paylink
            case "paidRequestLink": return .paidRequestLink
            default: return .transferSent
            }
        }()

        let state = decodeState(dto.state)

        let steps: [ActivityTxStep] = dto.steps?.map { stepDTO in
            let status: ActivityTxStepStatus = {
                switch stepDTO.status {
                case "done": return .done
                case "active": return .active
                default: return .upcoming
                }
            }()
            return ActivityTxStep(label: stepDTO.label, status: status, trailing: stepDTO.trailing)
        } ?? []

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
                opensExplorer: rowDTO.opensExplorer ?? false,
                url: rowDTO.url
            )
        }

        let paylinkInfo: ActivityTxPaylinkInfo? = dto.paylink.map { p in
            ActivityTxPaylinkInfo(
                claimURL: p.claimURL,
                claimURLSuffix: p.claimURLSuffix,
                claimMethod: p.claimMethod,
                claimableBy: p.claimableBy,
                createdAt: p.createdOn,
                expirationStatus: p.expirationStatus,
                refundEligible: p.refundEligible ?? false,
                refundLabel: p.refundLabel,
                refundDisabledReason: p.refundDisabledReason,
                paylinkStatus: PaylinkStatusKind(wire: p.paylinkStatus)
            )
        }

        let bottomAction: ActivityTxBottomAction? = {
            switch dto.bottomAction {
            case "none": return ActivityTxBottomAction.none
            case "viewOnEtherscan": return .viewOnEtherscan
            case "cancelReclaim": return .cancelReclaim
            default: return nil
            }
        }()

        // Decode `flowKind`. Default to
        // `.send` for legacy rows that omit the field — preserves the
        // legacy copy semantics unchanged.
        let flowKind: ActivityTxFlowKind = dto.flowKind.flatMap(ActivityTxFlowKind.init(rawValue:)) ?? .send

        // Decode contact identity (when the row's counterparty resolves to
        // a saved contact). Derives `heroAvatar` from the contact's
        // gradient colors so the hero shows the contact's initial instead
        // of the up/down arrow icon. React owns the variant-specific
        // caption via `heroSubtitleOverride`.
        let contact = dto.contact?.resolved
        let heroAvatar: ActivityTxAvatar? = contact.map { c in
            ActivityTxAvatar(name: c.name, colors: c.avatarColors)
        }

        return ActivityTxDetail(
            id: dto.id,
            kind: kind,
            counterparty: dto.counterparty,
            amount: dto.amountFormatted,
            createdOn: dto.createdOn,
            transactionId: dto.transactionId,
            state: state,
            steps: steps,
            paylink: paylinkInfo,
            infoRowsOverride: infoRows,
            heroAvatar: heroAvatar,
            contact: contact,
            bottomAction: bottomAction,
            explorerUrl: dto.explorerUrl,
            leg: leg,
            flowKind: flowKind,
            canShowCancel: dto.canShowCancel ?? false,
            autoPresentCancel: dto.autoPresentCancel ?? false,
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
        // Decode flowKind for kind-aware copy.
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
