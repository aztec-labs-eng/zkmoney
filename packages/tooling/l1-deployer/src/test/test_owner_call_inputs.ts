import assert from 'node:assert/strict';
import { test } from 'node:test';

import { planRegistrationFactories, registrationFactoryChain } from '../names/name_core.js';

const current = `0x${'1'.repeat(40)}`;
const earlier = `0x${'2'.repeat(40)}`;
const dropped = `0x${'3'.repeat(40)}`;

test('the whitelist chain starts with the current factory, then allows earlier ones and drops the dropped ones', () => {
  const plan = planRegistrationFactories({
    previous: [earlier, dropped],
    registrationFactory: current,
    droppedFactories: [dropped],
  });
  assert.deepEqual(plan, { whitelist: [current, earlier], dropped: [dropped] });
  const chain = registrationFactoryChain(plan, current);
  assert.deepEqual(chain.registrationFactories, {
    current: { factory: null, allowed: true, previous: null },
    f22222222222: { factory: earlier, allowed: true, previous: 'current' },
    f33333333333: { factory: dropped, allowed: false, previous: 'f22222222222' },
  });
  assert.equal(chain.lastRegistrationFactory, 'f33333333333');
});

test('a plan without pinned factories still has the current link of the chain', () => {
  const chain = registrationFactoryChain({ whitelist: [], dropped: [] }, undefined);
  assert.deepEqual(chain.registrationFactories, { current: { factory: null, allowed: true, previous: null } });
  assert.equal(chain.lastRegistrationFactory, 'current');
});
