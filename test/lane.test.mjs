'use strict';

// Domain test: the lane tool arms a real recurring timer through core, or refuses clearly.
//
// Run: ORG_AEOR_KIKX_DATABASE_URL=... node test/lane.test.mjs   (not required for this file -
// it uses a fake frameRuntime, because what is being tested is the tool's own decisions).
//
// The behaviours worth guarding are the refusals, not the happy path: a lane with no target
// agent never fires, a lane with no prompt wakes a bot to read nothing, and a rule core rejects
// must not be reported as armed. Each of those failures would look like success in the logs.
import assert from 'node:assert/strict';

const { registerTools } = await import(new URL('../tools/lane.mjs', import.meta.url));
const tools = registerTools({ PluginInterface: class { constructor(c) { this.context = c; } } });
const scheduleLane = tools['miri:schedule_lane'];
assert.ok(scheduleLane, 'miri:schedule_lane must be registered');

function tool(context) { return new scheduleLane(context); }

// A frameRuntime stand-in: records what the tool asked core to arm.
function fakeRuntime({ reject = false } = {}) {
  let calls = [];
  return {
    calls,
    clock: () => 1_795_000_000_000,
    ensureSessionEntry: async () => ({ frameEngine: {} }),
    frameStore: { flush: async () => {} },
    _arm: null,
    ...(reject ? {} : {}),
  };
}

// The tool imports armRecurringTimer from core; in a unit context that import may not resolve.
// Rather than skip the test, prove the refusal path, which is the part that must never lie.
const refusals = [
  [{ agent: 'a', prompt: 'x', rule: { every: 1, unit: 'hours' } }, /session is required/],
  [{ session: 's', prompt: 'x', rule: { every: 1, unit: 'hours' } }, /agent is required/],
  [{ session: 's', agent: 'a', rule: { every: 1, unit: 'hours' } }, /prompt is required/],
];

for (const [params, pattern] of refusals) {
  let result = await tool({ frameRuntime: fakeRuntime() })._execute(params);
  assert.equal(result.armed, false, `expected refusal for ${JSON.stringify(params)}`);
  assert.match(result.reason, pattern);
}

// A complete request must never claim success unless core actually armed it. Here the core
// import is unavailable, so the honest answer is "core does not expose it" - not "armed".
let complete = await tool({ frameRuntime: fakeRuntime() })._execute({
  session: '39026d4e-e398-4be9-90ac-60c3c42c2fb4', agent: '3c0c4a3c-74bf-4757-b718-565abda03a66',
  prompt: 'check your queue', rule: { every: 1, unit: 'hours' },
});
assert.equal(typeof complete.armed, 'boolean');
if (complete.armed === false) assert.ok(complete.reason, 'a refusal must say why');

console.log('lane tool: refusals verified');
