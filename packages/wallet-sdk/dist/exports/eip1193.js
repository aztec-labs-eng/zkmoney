var _SessionKeyManager_sessions, _Eip1193Account_eip1193Provider, _Eip1193Account_pendingAuthWits, _Eip1193Account_sessionKeyManager, _Eip1193AccountInterface_completeAddress, _Eip1193AccountInterface_nodeInfo, _Eip1193AccountInterface_pendingAuthWits;
import { __classPrivateFieldGet, __classPrivateFieldSet } from "tslib";
import { AccountWallet, AuthWitness, AztecAddress, Fr, } from "@aztec/aztec.js";
import { serde } from "../serde.js";
import { poseidon2Hash } from "@aztec/foundation/crypto";
export class SessionKeyManager {
    constructor(address) {
        this.address = address;
        // key: session id
        _SessionKeyManager_sessions.set(this, void 0);
        __classPrivateFieldSet(this, _SessionKeyManager_sessions, new Map(), "f");
        this.loadSessions();
    }
    loadSessions() {
        console.log("key ", "wallet-sdk_sessionkeys_" + this.address.toString().slice(0, 6));
        const sessionsJson = localStorage.getItem("wallet-sdk_sessionkeys_" + this.address.toString().slice(0, 6));
        console.log("sessionsJson: ", sessionsJson);
        if (sessionsJson) {
            try {
                const sessionsArray = JSON.parse(sessionsJson);
                console.log("sessionsArray: ", sessionsArray);
                __classPrivateFieldGet(this, _SessionKeyManager_sessions, "f").clear();
                sessionsArray.forEach(([key, value]) => {
                    const aztecAddress = AztecAddress.fromString(value.target); // Assumes a fromString method exists
                    __classPrivateFieldGet(this, _SessionKeyManager_sessions, "f").set(key, {
                        target: aztecAddress,
                        selector: value.selector,
                    });
                });
            }
            catch (error) {
                console.error("Failed to load sessions from localStorage:", error);
            }
        }
    }
    saveSessions() {
        try {
            const sessionsArray = Array.from(__classPrivateFieldGet(this, _SessionKeyManager_sessions, "f").entries()).map(([key, value]) => [key, { target: value.target.toString(), selector: value.selector }]);
            localStorage.setItem("wallet-sdk_sessionkeys_" + this.address.toString().slice(0, 6), JSON.stringify(sessionsArray));
        }
        catch (error) {
            console.error("Failed to save sessions to localStorage:", error);
        }
    }
    addSessions(targets, selectors) {
        targets.forEach((target, index) => {
            const selector = selectors[index].toString();
            const sessionId = this.getSessionId(target.toString(), selector.toString());
            __classPrivateFieldGet(this, _SessionKeyManager_sessions, "f").set(sessionId, { target, selector });
        });
        this.saveSessions();
    }
    removeSessions(key) {
        __classPrivateFieldGet(this, _SessionKeyManager_sessions, "f").delete(key);
        this.saveSessions();
    }
    getSessions() {
        return __classPrivateFieldGet(this, _SessionKeyManager_sessions, "f");
    }
    getSession(key) {
        return __classPrivateFieldGet(this, _SessionKeyManager_sessions, "f").get(key);
    }
    checkIsSessionTx(calls) {
        console.log("#sessions: ", __classPrivateFieldGet(this, _SessionKeyManager_sessions, "f").entries());
        console.log("calls: ", calls);
        console.log("calls[0].to: ", calls[0].to.toString());
        console.log("calls[0].selector: ", calls[0].selector.toString());
        const sessionId = this.getSessionId(calls[0].to.toString(), calls[0].selector.toString());
        console.log("sessionId: ", sessionId);
        if (__classPrivateFieldGet(this, _SessionKeyManager_sessions, "f").has(sessionId)) {
            return { isSessionTx: true, sessionId };
        }
        return { isSessionTx: false, sessionId: "" };
    }
    getSessionId(targetContract, selector) {
        return poseidon2Hash([
            Fr.fromString(targetContract),
            Fr.fromString(selector),
            Fr.fromString(this.address.toString()),
        ]).toString();
    }
}
_SessionKeyManager_sessions = new WeakMap();
// This is a terrible hack. More info here https://discord.com/channels/1144692727120937080/1215729116716728410
export class Eip1193Account extends AccountWallet {
    constructor(completeAddress, eip1193Provider, pxe, nodeInfo) {
        const typedEip1193Provider = eip1193Provider;
        const pendingAuthwits = [];
        const account = new Eip1193AccountInterface(completeAddress, nodeInfo, pendingAuthwits);
        super(pxe, account);
        _Eip1193Account_eip1193Provider.set(this, void 0);
        /**
         * HACK: this is a super hack until Aztec implements proper RPC with wallets.
         * The flow is to collect all AuthWit requests and send them in one aztec_sendTransaction RPC call.
         */
        _Eip1193Account_pendingAuthWits.set(this, void 0);
        _Eip1193Account_sessionKeyManager.set(this, void 0);
        __classPrivateFieldSet(this, _Eip1193Account_eip1193Provider, typedEip1193Provider, "f");
        __classPrivateFieldSet(this, _Eip1193Account_pendingAuthWits, pendingAuthwits, "f");
        __classPrivateFieldSet(this, _Eip1193Account_sessionKeyManager, new SessionKeyManager(completeAddress.address), "f");
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async sendTx(tx) {
        const { TxHash } = await import("@aztec/aztec.js");
        const calls = tx.executions.calls;
        const serializedExecs = await Promise.all(calls.map((e) => serde.FunctionCall.serialize(e)));
        let result;
        const isSessionTxResult = __classPrivateFieldGet(this, _Eip1193Account_sessionKeyManager, "f").checkIsSessionTx(calls);
        console.log("isSessionTxResult: ", isSessionTxResult);
        if (isSessionTxResult.isSessionTx) {
            console.log("is session tx");
            result = await __classPrivateFieldGet(this, _Eip1193Account_eip1193Provider, "f").request({
                method: "aztec_sendSessionKeyTransaction",
                params: [
                    {
                        from: this.account.getAddress().toString(),
                        call: serializedExecs[0],
                        authWitness: "",
                        sessionId: isSessionTxResult.sessionId,
                    },
                ],
            });
        }
        else {
            console.log("not session tx");
            result = await __classPrivateFieldGet(this, _Eip1193Account_eip1193Provider, "f").request({
                method: "aztec_sendTransaction",
                params: [
                    {
                        from: this.account.getAddress().toString(),
                        calls: serializedExecs,
                        authWitnesses: __classPrivateFieldGet(this, _Eip1193Account_pendingAuthWits, "f").map((x) => x.toString()),
                    },
                ],
            });
        }
        __classPrivateFieldGet(this, _Eip1193Account_pendingAuthWits, "f").splice(0, __classPrivateFieldGet(this, _Eip1193Account_pendingAuthWits, "f").length); // clear
        console.log("result: ", result);
        return TxHash.fromString(result);
    }
    async proveTx(txRequest, privateExecutionResult) {
        // forward data to `this.sendTx`
        return {
            privateExecutionResult,
            ...txRequest,
            toTx() {
                return this;
            },
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
        };
    }
    async simulateTx(txRequest, simulatePublic, msgSender, skipTxValidation) {
        return {
            simulatePublic,
            msgSender,
            skipTxValidation,
            ...txRequest,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
        };
    }
    async createTxExecutionRequest(executions) {
        // forward data to `this.simulateTx`
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return { executions };
    }
    async addSessionKeys(targets, selectors, functionNames) {
        await __classPrivateFieldGet(this, _Eip1193Account_eip1193Provider, "f").request({
            method: "aztec_add_session_key",
            params: [
                {
                    from: this.account.getAddress().toString(),
                    targets: targets.map((t) => t.toString()),
                    selectors: selectors.map((s) => s.toString()),
                    functionNames: functionNames,
                },
            ],
        });
        __classPrivateFieldGet(this, _Eip1193Account_sessionKeyManager, "f").addSessions(targets, selectors);
    }
    getSessionKeyManager() {
        return __classPrivateFieldGet(this, _Eip1193Account_sessionKeyManager, "f");
    }
}
_Eip1193Account_eip1193Provider = new WeakMap(), _Eip1193Account_pendingAuthWits = new WeakMap(), _Eip1193Account_sessionKeyManager = new WeakMap();
class Eip1193AccountInterface {
    constructor(address, nodeInfo, pendingAuthWits) {
        _Eip1193AccountInterface_completeAddress.set(this, void 0);
        _Eip1193AccountInterface_nodeInfo.set(this, void 0);
        _Eip1193AccountInterface_pendingAuthWits.set(this, void 0);
        __classPrivateFieldSet(this, _Eip1193AccountInterface_completeAddress, address, "f");
        __classPrivateFieldSet(this, _Eip1193AccountInterface_nodeInfo, nodeInfo, "f");
        __classPrivateFieldSet(this, _Eip1193AccountInterface_pendingAuthWits, pendingAuthWits, "f");
    }
    getCompleteAddress() {
        return __classPrivateFieldGet(this, _Eip1193AccountInterface_completeAddress, "f");
    }
    async createAuthWit(messageHash) {
        __classPrivateFieldGet(this, _Eip1193AccountInterface_pendingAuthWits, "f").push(messageHash);
        return new AuthWitness(Fr.random(), []);
    }
    async createTxExecutionRequest() {
        throw new Error("use account.sendTx");
    }
    getAddress() {
        return __classPrivateFieldGet(this, _Eip1193AccountInterface_completeAddress, "f").address;
    }
    getChainId() {
        return new Fr(__classPrivateFieldGet(this, _Eip1193AccountInterface_nodeInfo, "f").l1ChainId);
    }
    getVersion() {
        return new Fr(__classPrivateFieldGet(this, _Eip1193AccountInterface_nodeInfo, "f").protocolVersion);
    }
}
_Eip1193AccountInterface_completeAddress = new WeakMap(), _Eip1193AccountInterface_nodeInfo = new WeakMap(), _Eip1193AccountInterface_pendingAuthWits = new WeakMap();
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiZWlwMTE5My5qcyIsInNvdXJjZVJvb3QiOiIiLCJzb3VyY2VzIjpbIi4uLy4uL3NyYy9leHBvcnRzL2VpcDExOTMudHMiXSwibmFtZXMiOltdLCJtYXBwaW5ncyI6Ijs7QUFBQSxPQUFPLEVBQ0wsYUFBYSxFQUNiLFdBQVcsRUFDWCxZQUFZLEVBRVosRUFBRSxHQUtILE1BQU0saUJBQWlCLENBQUE7QUFJeEIsT0FBTyxFQUFFLEtBQUssRUFBRSxNQUFNLGFBQWEsQ0FBQTtBQUVuQyxPQUFPLEVBQUUsYUFBYSxFQUFFLE1BQU0sMEJBQTBCLENBQUE7QUFFeEQsTUFBTSxPQUFPLGlCQUFpQjtJQVU1QixZQUE2QixPQUFxQjtRQUFyQixZQUFPLEdBQVAsT0FBTyxDQUFjO1FBVGxELGtCQUFrQjtRQUNULDhDQU1SO1FBR0MsdUJBQUEsSUFBSSwrQkFBYSxJQUFJLEdBQUcsRUFBRSxNQUFBLENBQUE7UUFDMUIsSUFBSSxDQUFDLFlBQVksRUFBRSxDQUFBO0lBQ3JCLENBQUM7SUFFRCxZQUFZO1FBQ1YsT0FBTyxDQUFDLEdBQUcsQ0FBQyxNQUFNLEVBQUUseUJBQXlCLEdBQUcsSUFBSSxDQUFDLE9BQU8sQ0FBQyxRQUFRLEVBQUUsQ0FBQyxLQUFLLENBQUMsQ0FBQyxFQUFFLENBQUMsQ0FBQyxDQUFDLENBQUE7UUFDcEYsTUFBTSxZQUFZLEdBQUcsWUFBWSxDQUFDLE9BQU8sQ0FDdkMseUJBQXlCLEdBQUcsSUFBSSxDQUFDLE9BQU8sQ0FBQyxRQUFRLEVBQUUsQ0FBQyxLQUFLLENBQUMsQ0FBQyxFQUFFLENBQUMsQ0FBQyxDQUNoRSxDQUFBO1FBQ0QsT0FBTyxDQUFDLEdBQUcsQ0FBQyxnQkFBZ0IsRUFBRSxZQUFZLENBQUMsQ0FBQTtRQUMzQyxJQUFJLFlBQVksRUFBRSxDQUFDO1lBQ2pCLElBQUksQ0FBQztnQkFDSCxNQUFNLGFBQWEsR0FDakIsSUFBSSxDQUFDLEtBQUssQ0FBQyxZQUFZLENBQUMsQ0FBQTtnQkFDMUIsT0FBTyxDQUFDLEdBQUcsQ0FBQyxpQkFBaUIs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