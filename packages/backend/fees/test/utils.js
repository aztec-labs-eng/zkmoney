export async function profileInteraction(interaction, options) {
    const result = await interaction.profile({
        ...options,
        profileMode: "gates",
        skipProofGeneration: true,
    });
    const executionNames = (await interaction.request()).calls.map((call) => call.name);
    logProfileResult(result.executionSteps, executionNames);
}
export async function inspectTransaction(txHash, node) {
    const txEffect = await node.getTxEffect(txHash);
    if (!txEffect) {
        throw new Error(`No tx effect found for ${txHash.toString()}`);
    }
    const data = txEffect.data;
    const nullifierCount = data.nullifiers.filter((n) => !n.isZero()).length;
    const noteHashCount = data.noteHashes.filter((n) => !n.isZero()).length;
    const l2ToL1MsgCount = data.l2ToL1Msgs.filter((n) => !n.isZero()).length;
    const publicDataWriteCount = data.publicDataWrites.length;
    const privateLogCount = data.privateLogs.length;
    const publicLogCount = data.publicLogs.length;
    const contractClassLogCount = data.contractClassLogs.length;
    const transactionFee = data.transactionFee.toBigInt();
    const inspection = {
        txHash: txHash.toString(),
        transactionFee,
        nullifierCount,
        noteHashCount,
        l2ToL1MsgCount,
        publicDataWriteCount,
        privateLogCount,
        publicLogCount,
        contractClassLogCount,
    };
    logTxInspection(inspection);
    return inspection;
}
function logTxInspection(inspection) {
    const colWidths = { label: 24, value: 10 };
    const totalWidth = colWidths.label + colWidths.value + 3;
    console.log("\n" + "=".repeat(totalWidth));
    console.log("TX INSPECTION: " + inspection.txHash.slice(0, 18) + "…");
    console.log("=".repeat(totalWidth));
    console.log("┌" + "─".repeat(colWidths.label) + "┬" + "─".repeat(colWidths.value) + "┐");
    const rows = [
        ["Transaction Fee", inspection.transactionFee.toString()],
        ["Nullifiers", inspection.nullifierCount],
        ["Note Hashes", inspection.noteHashCount],
        ["L2→L1 Messages", inspection.l2ToL1MsgCount],
        ["Public Data Writes", inspection.publicDataWriteCount],
        ["Private Logs", inspection.privateLogCount],
        ["Public Logs", inspection.publicLogCount],
        ["Contract Class Logs", inspection.contractClassLogCount],
    ];
    for (const [label, value] of rows) {
        const l = (" " + label).padEnd(colWidths.label);
        const v = value.toString().padStart(colWidths.value - 1) + " ";
        console.log(`│${l}│${v}│`);
    }
    console.log("└" + "─".repeat(colWidths.label) + "┴" + "─".repeat(colWidths.value) + "┘");
}
// ── Execution profiling ──
function logProfileResult(executionSteps, label) {
    let totalGateCount = 0;
    const steps = [];
    for (const step of executionSteps) {
        steps.push({
            id: steps.length + 1,
            method: step.functionName,
            gateCount: step.gateCount ?? 0,
        });
        totalGateCount += step.gateCount ?? 0;
    }
    // Create table header
    console.log("\n" + "=".repeat(80));
    console.log("EXECUTION PROFILE: ", label);
    console.log("=".repeat(80));
    // Table header
    console.log("┌─────┬──────────────────────────────────────┬─────────────┐");
    console.log("│ ID  │ Method                               │ Gate Count  │");
    console.log("├─────┼──────────────────────────────────────┼─────────────┤");
    // Table rows
    for (const step of steps) {
        const id = step.id.toString().padStart(3);
        const method = step.method.padEnd(36);
        const gateCount = step.gateCount.toString().padStart(11);
        console.log(`│ ${id} │ ${method} │ ${gateCount} │`);
    }
    // Table footer with total
    console.log("├─────┼──────────────────────────────────────┼─────────────┤");
    const totalStr = totalGateCount.toString().padStart(11);
    console.log(`│     │ TOTAL                                │ ${totalStr} │`);
    console.log("└─────┴──────────────────────────────────────┴─────────────┘");
    console.log("=".repeat(80) + "\n");
}
//# sourceMappingURL=utils.js.map