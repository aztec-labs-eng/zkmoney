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
    /// Synth-row id, stable across the synth → real-hash patch; informational
    /// on the Swift side (React owns the queueId-based reads).
    var queueId: String? = nil
    /// wallet operation id; informational on the Swift side (the
    /// stage-feed wiring lives entirely in React).
    var operationId: String? = nil
    /// high-level pill — `"pending" | "successful" | "failed" | "cancelled"`.
    /// Optional for back-compat with non async-send rows.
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

final class TxDetailViewModel: ObservableObject {
    @Published var detail: ActivityTxDetail? = nil
}

struct NativeTxDetailContentView: View {
    @ObservedObject var viewModel: TxDetailViewModel
    var onClose: () -> Void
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
            highLevelStatus: dto.highLevelStatus.flatMap(ActivityTxHighLevelStatus.init(rawValue:))
        )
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
        case "awaitingClaim":
            return .awaitingClaim
        default:
            return .completed
        }
    }
}
