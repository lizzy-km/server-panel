'use strict';
// Shell script view for the Files editor: line numbers and colors behind a normal textarea, so the file stays editable.

const SHELL_WORDS = new Set('if then else elif fi for while until do done case esac in function select time return break continue exit local export readonly declare unset shift set source eval exec trap'.split(' '));

/** Split a script into [kind, text] pieces; joined, the texts are exactly the input. kind: '', comment, string, var, word. */
function shellTokens(src) {
  const out = [];
  const push = (kind, text) => { if (!text) return; const last = out[out.length - 1]; if (last && last[0] === kind) last[1] += text; else out.push([kind, text]); };
  const re = /(\\[\s\S])|(<<<)|(<<-?[ \t]*(['"]?)([A-Za-z_]\w*)\4)|('[^']*'?)|(")|(\$(?:\{[^}\n]*\}|[A-Za-z_]\w*|[0-9@#?$!*-]))|(#[^\n]*)|([A-Za-z_][\w-]*)|(\n)|([\s\S])/g;
  const inString = /(\\[\s\S])|(\$(?:\{[^}\n]*\}|[A-Za-z_]\w*|[0-9@#?$!*-]))|(")|([^\\$"]+|[\s\S])/g;
  const heredocs = [];
  let m;
  while ((m = re.exec(src))) {
    const [all, , , here, , tag, single, dq, variable, comment, word, newline] = m;
    const before = src[m.index - 1];
    if (here) { push('', all); heredocs.push(tag); }
    else if (single) push('string', all);
    else if (dq) {
      push('string', '"');
      inString.lastIndex = re.lastIndex;
      let s;
      while ((s = inString.exec(src))) { push(s[2] ? 'var' : 'string', s[0]); re.lastIndex = inString.lastIndex; if (s[3]) break; }
    } else if (variable) push('var', all);
    else if (comment) {
      // "#" starts a comment only at the start of a word: ${#x}, a#b and URLs are not comments
      if (before === undefined || /[\s;&|()]/.test(before)) push('comment', all);
      else { push('', '#'); re.lastIndex = m.index + 1; }
    } else if (word) push(SHELL_WORDS.has(all) && !(before && /[\w.\/$-]/.test(before)) && src[re.lastIndex] !== '=' ? 'word' : '', all);
    else if (newline) {
      push('', all);
      while (heredocs.length && re.lastIndex < src.length) { // the body of a here-document is data, not script
        const tagName = heredocs.shift();
        const end = new RegExp(`^\\t*${tagName}$`, 'm');
        end.lastIndex = 0;
        const rest = src.slice(re.lastIndex);
        const found = end.exec(rest);
        const length = found ? found.index : rest.length;
        push('string', rest.slice(0, length));
        re.lastIndex += length;
        if (found) { push('word', found[0]); re.lastIndex += found[0].length; }
      }
    } else push('', all);
  }
  return out;
}

const isShellScript = (path, text) => /\.(sh|bash)$/i.test(path) || /^#![^\n]*\b(ba|da|z)?sh\b/.test(text);

/** Wrap the editor's textarea. Returns { node, refresh(wrapOn) }. */
function shellEditor(ta) {
  const code = h('pre', { class: 'sh-code', 'aria-hidden': 'true' });
  const nums = h('pre', { class: 'sh-nums', 'aria-hidden': 'true' });
  const node = h('div', { class: 'sh-editor' }, nums, h('div', { class: 'sh-area' }, code, ta));
  const sync = () => { code.scrollTop = nums.scrollTop = ta.scrollTop; code.scrollLeft = ta.scrollLeft; };
  ta.addEventListener('scroll', sync);
  let painted = null;
  return {
    node,
    refresh(wrapOn) {
      node.classList.toggle('wrap', !!wrapOn);
      if (ta.value !== painted) {
        painted = ta.value;
        // very large files stay uncoloured so that typing does not lag
        const tokens = painted.length > 200000 ? [['', painted]] : shellTokens(painted);
        code.replaceChildren(...tokens.map(([kind, text]) => (kind ? h('span', { class: `sh-${kind}` }, text) : document.createTextNode(text))), document.createTextNode('\n '));
        nums.textContent = painted.split('\n').map((_, i) => i + 1).join('\n') + '\n ';
      }
      sync();
    },
  };
}

if (typeof module !== 'undefined') module.exports = { shellTokens, isShellScript };
