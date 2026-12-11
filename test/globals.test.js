'use strict';
/**
 * The frontend is plain <script> files that share one global scope: a top-level function (or const/let/class) declared twice silently
 * replaces the earlier one, and the page that used it breaks only when its button is clicked. This test lists every top-level name
 * and fails on a duplicate, so a new page cannot shadow another page's helper.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '..', 'public');

test('no two frontend scripts declare the same top-level name', () => {
  const seen = new Map(); const dupes = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js')).sort()) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of text.matchAll(/^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(|^(?:const|let|var|class)\s+([A-Za-z_$][\w$]*)\b/gm)) {
      const name = m[1] || m[2];
      if (seen.has(name)) dupes.push(`${name}: ${seen.get(name)} and ${f}`); else seen.set(name, f);
    }
  }
  assert.deepEqual(dupes, [], `declared twice in the global scope:\n${dupes.join('\n')}`);
});
