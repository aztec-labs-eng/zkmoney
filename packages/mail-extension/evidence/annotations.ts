import {
  SEMANTIC_LABELS,
  type InvoiceEvidence,
  type SemanticLabel,
} from "@obsidion/front-core/invoice-evidence"

/** Local review tool: predictions never prefill gold labels, and exports require an explicit click. */
export function mountAnnotations(container: HTMLElement, evidence: InvoiceEvidence): void {
  const element = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) => {
    const node = document.createElement(tag)
    if (text) node.textContent = text
    return node
  }
  const option = (value: string, text: string) => {
    const node = element("option", text)
    node.value = value
    return node
  }
  const wrap = (text: string, control: HTMLElement) => {
    const label = element("label", text + " ")
    label.append(control)
    return label
  }
  const type = element("select")
  type.setAttribute("aria-label", "Candidate type to annotate")
  for (const name of Object.keys(SEMANTIC_LABELS)) type.append(option(name, name))
  const previous = element("button", "Previous candidate")
  const next = element("button", "Next candidate")
  const position = element("p")
  const context = element("pre")
  const semantic = element("select")
  semantic.setAttribute("aria-label", "Reviewed semantic label")
  const save = element("button", "Save reviewed label")
  const count = element("p", "0 reviewed labels")
  const group = element("input")
  group.placeholder = "template-001"
  group.setAttribute("aria-label", "Supplier and template group")
  const split = element("select")
  split.setAttribute("aria-label", "Dataset split")
  for (const name of ["development", "train", "validation", "test"])
    split.append(option(name, name))
  const reviewed = element("input")
  reviewed.type = "checkbox"
  reviewed.setAttribute("aria-label", "Labels reviewed against invoice")
  const download = element("button", "Export local annotations")
  const notice = element("p")
  const labels = new Map<number, SemanticLabel>()
  let index = 0
  const candidates = () => evidence.candidates.filter((candidate) => candidate.type === type.value)
  const contexts = new Map(evidence.contexts.map((item) => [item.candidateId, item]))
  const display = () => {
    const items = candidates()
    index = Math.max(0, Math.min(index, items.length - 1))
    const candidate = items[index]
    position.textContent = candidate
      ? `Candidate ${index + 1} of ${items.length}; page ${candidate.page}`
      : "No candidates of this type"
    context.textContent = candidate ? contexts.get(candidate.id)!.text : ""
    semantic.replaceChildren(option("", "Unlabelled"))
    if (candidate) {
      for (const label of SEMANTIC_LABELS[candidate.type]) semantic.append(option(label, label))
      semantic.value = labels.get(candidate.id) ?? ""
    }
    previous.disabled = index === 0
    next.disabled = index >= items.length - 1
    save.disabled = !candidate
  }
  type.addEventListener("change", () => {
    index = 0
    display()
  })
  previous.addEventListener("click", () => {
    index--
    display()
  })
  next.addEventListener("click", () => {
    index++
    display()
  })
  save.addEventListener("click", () => {
    const candidate = candidates()[index]
    if (!candidate) return
    if (semantic.value) labels.set(candidate.id, semantic.value as SemanticLabel)
    else labels.delete(candidate.id)
    count.textContent = `${labels.size} reviewed labels`
    reviewed.checked = false
  })
  download.addEventListener("click", () => {
    if (!labels.size || !group.value.trim() || !reviewed.checked) {
      notice.textContent =
        "Add a group, save at least one label, and confirm your review before exporting."
      return
    }
    const dataset = {
      version: 1,
      documents: [
        {
          id: evidence.documentSha256,
          groupId: group.value.trim(),
          split: split.value,
          provenance: "reviewed",
          candidates: evidence.candidates,
          contexts: evidence.contexts,
          labels: [...labels]
            .sort(([a], [b]) => a - b)
            .map(([candidateId, label]) => ({ candidateId, label })),
        },
      ],
    }
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(dataset)], { type: "application/json" }),
    )
    const link = element("a")
    link.href = url
    link.download = "invoice-annotations.json"
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    notice.textContent = "Annotations exported locally. Unlabelled candidates remain unlabelled."
  })
  container.replaceChildren(
    element(
      "p",
      "Review source context and the original PDF. Labels start empty; model predictions are not used as answers.",
    ),
    wrap("Candidate type", type),
    previous,
    next,
    position,
    context,
    wrap("Semantic label", semantic),
    save,
    count,
    element(
      "p",
      "Use the same group for related supplier/template variants. Previously examined invoices belong in development; reserve test data before fitting.",
    ),
    wrap("Supplier/template group", group),
    wrap("Split", split),
    wrap("I reviewed these labels against the invoice", reviewed),
    download,
    element("p", "Exports contain invoice text and must stay local."),
    notice,
  )
  display()
}
