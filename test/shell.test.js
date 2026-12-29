'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { shellTokens, isShellScript } = require('../public/shell');
const { WORKER_SCRIPT } = require('../server/lib/claudeworker');

const of = (src, kind) => shellTokens(src).filter((t) => t[0] === kind).map((t) => t[1]);

test('shell view: the pieces join back to exactly the file', () => {
  for (const src of [WORKER_SCRIPT, '', 'echo "open', "x='open", 'cat <<EOF\nno end', 'a <<< "$b"\nif x; then :; fi\n', '\\', '"a\\"b $c" # d\n']) {
    assert.equal(shellTokens(src).map((t) => t[1]).join(''), src);
  }
});

test('shell view: comments, strings, variables and keywords', () => {
  const src = '# top\nif [ ${#x} -gt 1 ]; then echo "hi $name" \'# no\'; fi # end\ncat <<EOF\nif # text\nEOF\necho a#b done-file\n';
  assert.deepEqual(of(src, 'comment'), ['# top', '# end']);
  assert.deepEqual(of(src, 'var'), ['${#x}', '$name']);
  assert.deepEqual(of(src, 'word'), ['if', 'then', 'fi', 'EOF']);
  assert.ok(of(src, 'string').includes('if # text\n'));
  assert.ok(isShellScript('/a/b.sh', '') && isShellScript('/a/run', '#!/usr/bin/env bash\n') && !isShellScript('/a/notes.txt', 'echo hi'));
});
