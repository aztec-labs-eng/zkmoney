import { __esDecorate, __runInitializers } from "tslib";
import { sleep } from '../sleep/index.js';
import { memoize } from './memoize.js';
let Memoized = (() => {
    let _instanceExtraInitializers = [];
    let _voidPublic_decorators;
    let _synchPublic_decorators;
    let _synchPrivate_decorators;
    let _asyncPublic_decorators;
    let _asyncPrivate_decorators;
    let _asyncVoid_decorators;
    return class Memoized {
        static {
            const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(null) : void 0;
            _voidPublic_decorators = [memoize];
            _synchPublic_decorators = [memoize];
            _synchPrivate_decorators = [memoize];
            _asyncPublic_decorators = [memoize];
            _asyncPrivate_decorators = [memoize];
            _asyncVoid_decorators = [memoize];
            __esDecorate(this, null, _voidPublic_decorators, { kind: "method", name: "voidPublic", static: false, private: false, access: { has: obj => "voidPublic" in obj, get: obj => obj.voidPublic }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _synchPublic_decorators, { kind: "method", name: "synchPublic", static: false, private: false, access: { has: obj => "synchPublic" in obj, get: obj => obj.synchPublic }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _synchPrivate_decorators, { kind: "method", name: "synchPrivate", static: false, private: false, access: { has: obj => "synchPrivate" in obj, get: obj => obj.synchPrivate }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _asyncPublic_decorators, { kind: "method", name: "asyncPublic", static: false, private: false, access: { has: obj => "asyncPublic" in obj, get: obj => obj.asyncPublic }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _asyncPrivate_decorators, { kind: "method", name: "asyncPrivate", static: false, private: false, access: { has: obj => "asyncPrivate" in obj, get: obj => obj.asyncPrivate }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _asyncVoid_decorators, { kind: "method", name: "asyncVoid", static: false, private: false, access: { has: obj => "asyncVoid" in obj, get: obj => obj.asyncVoid }, metadata: _metadata }, null, _instanceExtraInitializers);
            if (_metadata) Object.defineProperty(this, Symbol.metadata, { enumerable: true, configurable: true, writable: true, value: _metadata });
        }
        counters = (__runInitializers(this, _instanceExtraInitializers), {});
        voidPublic() {
            this.inc('voidPublic');
        }
        synchPublic() {
            this.inc('synchPublic');
            return this.counters['synchPublic'] + 10;
        }
        callSyncPrivate() {
            this.synchPrivate();
            this.synchPrivate();
        }
        synchPrivate() {
            this.inc('synchPrivate');
            return this.counters['synchPrivate'] + 20;
        }
        async asyncPublic() {
            this.inc('asyncPublic');
            await sleep(1);
            return this.counters['asyncPublic'] + 30;
        }
        async callAsyncPrivate() {
            await this.asyncPrivate();
            await this.asyncPrivate();
        }
        async asyncPrivate() {
            this.inc('asyncPrivate');
            await sleep(1);
            return this.counters['asyncPrivate'] + 40;
        }
        async asyncVoid() {
            this.inc('asyncVoid');
            await sleep(1);
        }
        inc(name) {
            if (!(name in this.counters)) {
                this.counters[name] = 0;
            }
            this.counters[name]++;
        }
    };
})();
describe('memoize', () => {
    let memoized;
    beforeEach(() => {
        memoized = new Memoized();
    });
    it('memoizes public void', () => {
        memoized.voidPublic();
        memoized.voidPublic();
        expect(memoized.counters['voidPublic']).toBe(1);
    });
    it('memoizes public synchronous', () => {
        expect(memoized.synchPublic()).toBe(11);
        expect(memoized.synchPublic()).toBe(11);
        expect(memoized.counters['synchPublic']).toBe(1);
    });
    it('memoizes private synchronous', () => {
        memoized.callSyncPrivate();
        memoized.callSyncPrivate();
        expect(memoized.counters['synchPrivate']).toBe(1);
    });
    it('memoizes public asynchronous', async () => {
        expect(await memoized.asyncPublic()).toBe(31);
        expect(await memoized.asyncPublic()).toBe(31);
        expect(memoized.counters['asyncPublic']).toBe(1);
    });
    it('memoizes private asynchronous', async () => {
        await memoized.callAsyncPrivate();
        await memoized.callAsyncPrivate();
        expect(memoized.counters['asyncPrivate']).toBe(1);
    });
    it('memoizes void asynchronous', async () => {
        await memoized.asyncVoid();
        await memoized.asyncVoid();
        expect(memoized.counters['asyncVoid']).toBe(1);
    });
});
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoibWVtb2l6ZS50ZXN0LmpzIiwic291cmNlUm9vdCI6IiIsInNvdXJjZXMiOlsiLi4vLi4vc3JjL2RlY29yYXRvcnMvbWVtb2l6ZS50ZXN0LnRzIl0sIm5hbWVzIjpbXSwibWFwcGluZ3MiOiI7QUFBQSxPQUFPLEVBQUUsS0FBSyxFQUFFLE1BQU0sbUJBQW1CLENBQUM7QUFDMUMsT0FBTyxFQUFFLE9BQU8sRUFBRSxNQUFNLGNBQWMsQ0FBQztJQUVqQyxRQUFROzs7Ozs7OztpQkFBUixRQUFROzs7c0NBR1gsT0FBTzt1Q0FLUCxPQUFPO3dDQVdQLE9BQU87dUNBTVAsT0FBTzt3Q0FZUCxPQUFPO3FDQU9QLE9BQU87WUF4Q1IsaUxBQUEsVUFBVSw2REFFVDtZQUdELG9MQUFBLFdBQVcsNkRBR1Y7WUFRRCx1TEFBUSxZQUFZLDZEQUduQjtZQUdELG9MQUFNLFdBQVcsNkRBSWhCO1lBUUQsdUxBQWMsWUFBWSw2REFJekI7WUFHRCw4S0FBTSxTQUFTLDZEQUdkOzs7UUEvQ2UsUUFBUSxJQURwQixtREFBUSxFQUN1QyxFQUFFLEVBQUM7UUFHdEQsVUFBVTtZQUNSLElBQUksQ0FBQyxHQUFHLENBQUMsWUFBWSxDQUFDLENBQUM7UUFDekIsQ0FBQztRQUdELFdBQVc7WUFDVCxJQUFJLENBQUMsR0FBRyxDQUFDLGFBQWEsQ0FBQyxDQUFDO1lBQ3hCLE9BQU8sSUFBSSxDQUFDLFFBQVEsQ0FBQyxhQUFhLENBQUMsR0FBRyxFQUFFLENBQUM7UUFDM0MsQ0FBQztRQUVELGVBQWU7WUFDYixJQUFJLENBQUMsWUFBWSxFQUFFLENBQUM7WUFDcEIsSUFBSSxDQUFDLFlBQVksRUFBRSxDQUFDO1FBQ3RCLENBQUM7UUFHTyxZQUFZO1lBQ2xCLElBQUksQ0FBQyxHQUFHLENBQUMsY0FBYyxDQUFDLENBQUM7WUFDekIsT0FBTyxJQUFJLENBQUMsUUFBUSxDQUFDLGNBQWMsQ0FBQyxHQUFHLEVBQUUsQ0FBQztRQUM1QyxDQUFDO1FBR0QsS0FBSyxDQUFDLFdBQVc7WUFDZixJQUFJLENBQUMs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