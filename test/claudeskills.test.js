'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const S = require('../server/lib/claudeskills');

test('skills: names, apps and lengths are checked before anything reaches the database', async () => {
  assert.throws(() => S.draftPrompt({ wanted: '' }), /Describe/);
  assert.match(S.draftPrompt({ wanted: 'short slogans', current: 'be brief' }), /short slogans[\s\S]*be brief/);
  for (const bad of [{ name: "a'b", instructions: 'x' }, { name: 'ok', instructions: '' }, { name: 'ok', instructions: 'x'.repeat(8001) }]) await assert.rejects(S.save(null, null, bad, 'u'));
  await assert.rejects(S.learn(null, null, "x'; --", 'u'), /Choose an app/);
  await assert.rejects(S.remove(null, null, 'a b'), /Skill name/);
});
