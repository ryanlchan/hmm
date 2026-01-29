// Test track changes logic with jsdom
// Run: npm install jsdom && node test-track-changes.js

const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!DOCTYPE html><div id="editor" contenteditable="true"></div>');
const { document, Node } = dom.window;

// === Functions extracted from index.html ===

function escapeHtml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function tokenize(text) {
  return text.split(/(\s+)/).filter(t => t.length > 0);
}

function computeLCS(a, b) {
  const m = a.length, n = b.length;
  const dp = Array(m + 1).fill(null).map(() => Array(n + 1).fill(0));

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (a[i-1] === b[j-1]) {
        dp[i][j] = dp[i-1][j-1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i-1][j], dp[i][j-1]);
      }
    }
  }

  const lcs = [];
  let i = m, j = n;
  while (i > 0 && j > 0) {
    if (a[i-1] === b[j-1]) {
      lcs.unshift(a[i-1]);
      i--; j--;
    } else if (dp[i-1][j] > dp[i][j-1]) {
      i--;
    } else {
      j--;
    }
  }
  return lcs;
}

function computeWordDiff(original, current) {
  if (original === current) {
    return escapeHtml(current);
  }

  const origWords = tokenize(original);
  const currWords = tokenize(current);

  if (origWords.length === currWords.length &&
      origWords.every((w, i) => w === currWords[i])) {
    return escapeHtml(current);
  }

  const lcs = computeLCS(origWords, currWords);
  const result = [];
  let oi = 0, ci = 0, li = 0;

  while (oi < origWords.length || ci < currWords.length) {
    if (oi < origWords.length && ci < currWords.length && origWords[oi] === currWords[ci]) {
      result.push(escapeHtml(currWords[ci]));
      oi++; ci++;
      if (li < lcs.length && lcs[li] === currWords[ci-1]) li++;
    } else if (li < lcs.length && oi < origWords.length && ci < currWords.length &&
        origWords[oi] === lcs[li] && currWords[ci] === lcs[li]) {
      result.push(escapeHtml(currWords[ci]));
      oi++; ci++; li++;
    } else if (li < lcs.length && ci < currWords.length && currWords[ci] === lcs[li]) {
      result.push(`<span class="deletion">${escapeHtml(origWords[oi])}</span>`);
      oi++;
    } else if (li < lcs.length && oi < origWords.length && origWords[oi] === lcs[li]) {
      result.push(`<span class="addition">${escapeHtml(currWords[ci])}</span>`);
      ci++;
    } else if (oi < origWords.length && ci < currWords.length) {
      if (origWords[oi] === currWords[ci]) {
        result.push(escapeHtml(currWords[ci]));
        oi++; ci++;
      } else {
        result.push(`<span class="deletion">${escapeHtml(origWords[oi])}</span>`);
        result.push(`<span class="addition">${escapeHtml(currWords[ci])}</span>`);
        oi++; ci++;
      }
    } else if (oi < origWords.length) {
      result.push(`<span class="deletion">${escapeHtml(origWords[oi])}</span>`);
      oi++;
    } else if (ci < currWords.length) {
      result.push(`<span class="addition">${escapeHtml(currWords[ci])}</span>`);
      ci++;
    }
  }

  return result.join('');
}

// Note: This function uses innerHTML for testing the track changes feature.
// In production, the app uses innerHTML to render diff markup which is
// generated internally (not from user input), so XSS is not a concern.
function setEditorHTML(editor, html) {
  editor.innerHTML = html;
}

function getPlainText(editor) {
  // Fast path: no track changes markup
  if (!editor.querySelector('.deletion')) {
    return editor.textContent;
  }

  // Walk DOM tree, collecting text from non-deletion nodes
  let result = '';
  function collect(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      result += node.textContent;
    } else if (node.nodeType === Node.ELEMENT_NODE &&
               !node.classList.contains('deletion')) {
      for (const child of node.childNodes) {
        collect(child);
      }
    }
  }
  for (const child of editor.childNodes) {
    collect(child);
  }
  return result;
}

// === Test Runner ===

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`✓ ${name}`);
    passed++;
  } catch (e) {
    console.log(`✗ ${name}`);
    console.log(`  ${e.message}`);
    failed++;
  }
}

function assertEqual(actual, expected, msg = '') {
  if (actual !== expected) {
    throw new Error(`${msg}\n  Expected: ${JSON.stringify(expected)}\n  Actual:   ${JSON.stringify(actual)}`);
  }
}

function assertTrue(value, msg = '') {
  if (!value) {
    throw new Error(msg || 'Expected true but got false');
  }
}

// === Tests ===

console.log('\n=== getPlainText Tests ===\n');

test('plain text without markup', () => {
  const editor = document.getElementById('editor');
  setEditorHTML(editor, 'Hello world');
  assertEqual(getPlainText(editor), 'Hello world');
});

test('text with deletion span - should exclude deletion', () => {
  const editor = document.getElementById('editor');
  setEditorHTML(editor, '<span class="deletion">old</span><span class="addition">new</span> text');
  assertEqual(getPlainText(editor), 'new text');
});

test('messageChannel scenario - after adding space', () => {
  const editor = document.getElementById('editor');
  // Simulates: original "messageChannel" changed to "message Channel"
  setEditorHTML(editor, '<span class="deletion">messageChannel</span><span class="addition">message</span> <span class="addition">Channel</span>');
  assertEqual(getPlainText(editor), 'message Channel');
});

test('messageChannel scenario - after removing space (undo)', () => {
  const editor = document.getElementById('editor');
  // Simulates: user edited back to "messageChannel"
  setEditorHTML(editor, '<span class="deletion">messageChannel</span><span class="addition">messageChannel</span>');
  assertEqual(getPlainText(editor), 'messageChannel');
});

test('nested spans - should handle correctly', () => {
  const editor = document.getElementById('editor');
  setEditorHTML(editor, 'prefix <span class="deletion">del <span>nested</span></span><span class="addition">add</span> suffix');
  assertEqual(getPlainText(editor), 'prefix add suffix');
});

test('multiple deletions', () => {
  const editor = document.getElementById('editor');
  setEditorHTML(editor, '<span class="deletion">a</span>b<span class="deletion">c</span>d');
  assertEqual(getPlainText(editor), 'bd');
});

test('empty editor', () => {
  const editor = document.getElementById('editor');
  setEditorHTML(editor, '');
  assertEqual(getPlainText(editor), '');
});

test('only deletions - should return empty', () => {
  const editor = document.getElementById('editor');
  setEditorHTML(editor, '<span class="deletion">everything deleted</span>');
  assertEqual(getPlainText(editor), '');
});

console.log('\n=== computeWordDiff Tests ===\n');

test('identical strings return plain text', () => {
  const result = computeWordDiff('hello world', 'hello world');
  assertEqual(result, 'hello world');
  assertTrue(!result.includes('class='), 'Should not have markup');
});

test('simple word change', () => {
  const result = computeWordDiff('hello world', 'hello there');
  assertTrue(result.includes('class="deletion"'), 'Should have deletion');
  assertTrue(result.includes('class="addition"'), 'Should have addition');
  assertTrue(result.includes('>world<'), 'Should show world as deleted');
  assertTrue(result.includes('>there<'), 'Should show there as added');
});

test('adding a space in word', () => {
  const result = computeWordDiff('messageChannel', 'message Channel');
  assertTrue(result.includes('class="deletion"'), 'Should have deletion');
  assertTrue(result.includes('class="addition"'), 'Should have addition');
});

test('whitespace only change', () => {
  const result = computeWordDiff('a  b', 'a b');
  // Should show the whitespace difference
  assertTrue(result.includes('class='), 'Should have markup for whitespace change');
});

console.log('\n=== Integration Tests (Full Cycle) ===\n');

test('edit then undo - text should match original', () => {
  const editor = document.getElementById('editor');
  const original = 'The messageChannel handles communication';

  // Step 1: Set original
  editor.textContent = original;
  assertEqual(getPlainText(editor), original);

  // Step 2: Simulate edit (add space)
  const edited = 'The message Channel handles communication';
  const diffHtml = computeWordDiff(original, edited);
  setEditorHTML(editor, diffHtml);

  // Verify track changes are shown
  assertTrue(editor.innerHTML.includes('class="deletion"'), 'Should show deletions');
  assertTrue(editor.innerHTML.includes('class="addition"'), 'Should show additions');

  // Verify extracted text matches edited version
  assertEqual(getPlainText(editor), edited);

  // Step 3: Simulate undo by editing within track changes
  // User removes the space, so addition becomes "messageChannel"
  const currentHtml = editor.innerHTML;
  const undoneHtml = currentHtml.replace(
    /<span class="addition">message<\/span> <span class="addition">Channel<\/span>/,
    '<span class="addition">messageChannel</span>'
  );
  setEditorHTML(editor, undoneHtml);

  // Now extracted text should match original
  const extracted = getPlainText(editor);
  assertEqual(extracted, original, 'After undo, text should match original');
});

test('multiple edits then full undo', () => {
  const editor = document.getElementById('editor');
  const original = 'foo bar baz';

  // Edit to "foo BAR baz"
  setEditorHTML(editor, computeWordDiff(original, 'foo BAR baz'));
  assertEqual(getPlainText(editor), 'foo BAR baz');

  // "Undo" back to original
  setEditorHTML(editor, computeWordDiff(original, original));
  assertEqual(getPlainText(editor), original);
  assertTrue(!editor.innerHTML.includes('class='), 'Should be plain text after undo');
});

test('fast path optimization works', () => {
  const editor = document.getElementById('editor');

  // Plain text - should use fast path (no querySelector needed conceptually)
  setEditorHTML(editor, 'plain text without any spans');
  assertEqual(getPlainText(editor), 'plain text without any spans');

  // With spans - should walk DOM
  setEditorHTML(editor, '<span class="deletion">x</span>y');
  assertEqual(getPlainText(editor), 'y');
});

// === Summary ===

console.log('\n=== Summary ===\n');
console.log(`Passed: ${passed}`);
console.log(`Failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
