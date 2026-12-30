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

test('skills: an uploaded file gives a safe name and the instructions without the header', () => {
  const { parseSkillFile } = require('../public/claudeskills');
  assert.deepEqual(parseSkillFile('SKILL.md', '\uFEFF---\r\nname: "Product Description"\r\ndescription: x\r\n---\r\n\r\nBe brief.\r\n'), { name: 'Product-Description', instructions: 'Be brief.' });
  assert.deepEqual(parseSkillFile('auto-house style.txt', 'Use British English.\n---\nmore'), { name: 'house-style', instructions: 'Use British English.\n---\nmore' });
  assert.equal(parseSkillFile('SKILL.md', 'x').name, '');
});
