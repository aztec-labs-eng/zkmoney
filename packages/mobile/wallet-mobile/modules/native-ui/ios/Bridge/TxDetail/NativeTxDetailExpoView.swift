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

struct NativeTxDetailDTO: Decodable {
    let id: String
    let kind: String
    let counterparty: String
    let amountFormatted: String
    let createdOn: String
    let transactionId: String
    let state: NativeTxDetailStateDTO
    var steps: [NativeTxDetailStepDTO] = []
    /// U10: race-leg classification of this row. `'send'` (default), `'cancel'`,
    /// `'speedup'`. Optional for back-compat — older JSON omits the field.
    var leg: String? = nil
    /// U10: whether to expose the Cancel affordance for this row.
    var canShowCancel: Bool? = nil
    /// U10: whether to expose the Speed Up affordance for this row.
    var canShowSpeedUp: Bool? = nil
    /// U10: cancel/speedup-leg rows to render under the original.
    var legs: [NativeTxDetailLegDTO]? = nil
}

final class TxDetailViewModel: ObservableObject {
    @Published var detail: ActivityTxDetail? = nil
}

struct NativeTxDetailContentView: View {
    @ObservedObject var viewModel: TxDetailViewModel
    var onClose: () -> Void
    var onDelete: () -> Void

    var body: some View {
        if let detail = viewModel.detail {
            ActivityTransactionDetailSheet(
                detail: detail,
                onClose: onClose,
                onDelete: onDelete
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

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = NativeTxDetailContentView(
                viewModel: viewModel,
                onClose: { [weak self] in self?.onClose() },
                onDelete: { [weak self] in self?.onDelete() }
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
            case "speedup": return .speedup
            default: return .send
            }
        }()

        let legs: [ActivityTxLegRow] = (dto.legs ?? []).map { legDTO in
            let legKind: ActivityTxLegKind = {
                switch legDTO.leg {
                case "cancel": return .cancel
                case "speedup": return .speedup
                default: return .send
                }
            }()
            return ActivityTxLegRow(
                id: legDTO.id,
                leg: legKind,
                state: decodeState(legDTO.state)
            )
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
            leg: leg,
            canShowCancel: dto.canShowCancel ?? false,
            canShowSpeedUp: dto.canShowSpeedUp ?? false,
            legs: legs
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
        case "replaced":
            return .replaced
        case "awaitingClaim":
            return .awaitingClaim
        default:
            return .completed
        }
    }
}
