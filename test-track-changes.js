// Test track changes logic with jsdom + jsdiff
// Run: npm install && node test-track-changes.js
// Keep in sync with computeWordDiff/getPlainText in index.html

const { JSDOM } = require('jsdom');
const Diff = require('diff');

const dom = new JSDOM('<!DOCTYPE html><div id="editor" contenteditable="true"></div>');
const { document, Node } = dom.window;

// === Functions matching index.html production code ===

function escapeHtml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Uses jsdiff — keep in sync with index.html
function computeWordDiff(original, current) {
  if (original === current) return escapeHtml(current);
  return Diff.diffWords(original, current).map(part => {
    const escaped = escapeHtml(part.value);
    if (part.added) return `<span class="addition">${escaped}</span>`;
    if (part.removed) return `<span class="deletion" contenteditable="false">${escaped}</span>`;
    return escaped;
  }).join('');
}

// Note: setEditorHTML uses innerHTML for testing the track changes feature.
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
    console.log(`\u2713 ${name}`);
    passed++;
  } catch (e) {
    console.log(`\u2717 ${name}`);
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

function assertFalse(value, msg = '') {
  if (value) {
    throw new Error(msg || 'Expected false but got true');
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
  setEditorHTML(editor, '<span class="deletion" contenteditable="false">old</span><span class="addition">new</span> text');
  assertEqual(getPlainText(editor), 'new text');
});

test('messageChannel scenario - after adding space', () => {
  const editor = document.getElementById('editor');
  setEditorHTML(editor, '<span class="deletion" contenteditable="false">messageChannel</span><span class="addition">message</span> <span class="addition">Channel</span>');
  assertEqual(getPlainText(editor), 'message Channel');
});

test('messageChannel scenario - after removing space (undo)', () => {
  const editor = document.getElementById('editor');
  setEditorHTML(editor, '<span class="deletion" contenteditable="false">messageChannel</span><span class="addition">messageChannel</span>');
  assertEqual(getPlainText(editor), 'messageChannel');
});

test('nested spans - should handle correctly', () => {
  const editor = document.getElementById('editor');
  setEditorHTML(editor, 'prefix <span class="deletion" contenteditable="false">del <span>nested</span></span><span class="addition">add</span> suffix');
  assertEqual(getPlainText(editor), 'prefix add suffix');
});

test('multiple deletions', () => {
  const editor = document.getElementById('editor');
  setEditorHTML(editor, '<span class="deletion" contenteditable="false">a</span>b<span class="deletion" contenteditable="false">c</span>d');
  assertEqual(getPlainText(editor), 'bd');
});

test('empty editor', () => {
  const editor = document.getElementById('editor');
  setEditorHTML(editor, '');
  assertEqual(getPlainText(editor), '');
});

test('only deletions - should return empty', () => {
  const editor = document.getElementById('editor');
  setEditorHTML(editor, '<span class="deletion" contenteditable="false">everything deleted</span>');
  assertEqual(getPlainText(editor), '');
});

console.log('\n=== computeWordDiff Tests ===\n');

test('identical strings return plain text (no markup)', () => {
  const result = computeWordDiff('hello world', 'hello world');
  assertEqual(result, 'hello world');
  assertFalse(result.includes('class='), 'Should not have markup');
});

test('word replacement produces deletion + addition spans', () => {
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

test('whitespace-only changes (diffWords normalizes whitespace)', () => {
  // diffWords treats whitespace between same words as unchanged
  const result = computeWordDiff('a  b', 'a b');
  // diffWords may or may not mark whitespace changes — verify no crash
  // and that plain text round-trips correctly
  const editor = document.getElementById('editor');
  setEditorHTML(editor, result);
  assertEqual(getPlainText(editor), 'a b');
});

test('multi-line edits', () => {
  const result = computeWordDiff('line one\nline two', 'line one\nline THREE');
  assertTrue(result.includes('class="deletion"'), 'Should have deletion');
  assertTrue(result.includes('class="addition"'), 'Should have addition');
});

test('getPlainText excludes deletion text from diff output', () => {
  const editor = document.getElementById('editor');
  const html = computeWordDiff('hello world', 'hello there');
  setEditorHTML(editor, html);
  assertEqual(getPlainText(editor), 'hello there');
});

test('deletion spans have contenteditable="false"', () => {
  const result = computeWordDiff('hello world', 'hello there');
  assertTrue(result.includes('contenteditable="false"'), 'Deletion spans should be non-editable');
  const deletionMatch = result.match(/<span class="deletion" contenteditable="false">/);
  assertTrue(!!deletionMatch, 'contenteditable="false" should be on deletion spans');
});

test('addition spans do NOT have contenteditable="false"', () => {
  const result = computeWordDiff('hello world', 'hello there');
  const additionSpans = result.match(/<span class="addition"[^>]*>/g);
  assertTrue(!!additionSpans, 'Should have addition spans');
  for (const span of additionSpans) {
    assertFalse(span.includes('contenteditable'), 'Addition spans should not have contenteditable');
  }
});

test('complete deletion (all text removed)', () => {
  const result = computeWordDiff('hello world', '');
  assertTrue(result.includes('class="deletion"'), 'Should have deletion');
  assertFalse(result.includes('class="addition"'), 'Should not have addition');
});

test('complete addition (from empty)', () => {
  const result = computeWordDiff('', 'hello world');
  assertTrue(result.includes('class="addition"'), 'Should have addition');
  assertFalse(result.includes('class="deletion"'), 'Should not have deletion');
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
});

test('add-then-undo round-trip', () => {
  const editor = document.getElementById('editor');
  const original = 'foo bar baz';

  // Edit to "foo BAR baz"
  setEditorHTML(editor, computeWordDiff(original, 'foo BAR baz'));
  assertEqual(getPlainText(editor), 'foo BAR baz');

  // "Undo" back to original
  setEditorHTML(editor, computeWordDiff(original, original));
  assertEqual(getPlainText(editor), original);
  assertFalse(editor.innerHTML.includes('class='), 'Should be plain text after undo');
});

test('fast path optimization works', () => {
  const editor = document.getElementById('editor');

  // Plain text - should use fast path
  setEditorHTML(editor, 'plain text without any spans');
  assertEqual(getPlainText(editor), 'plain text without any spans');

  // With spans - should walk DOM
  setEditorHTML(editor, '<span class="deletion" contenteditable="false">x</span>y');
  assertEqual(getPlainText(editor), 'y');
});

test('multiple edits produce correct plain text', () => {
  const editor = document.getElementById('editor');
  const original = 'The quick brown fox jumps';
  const edited = 'A slow brown cat leaps';
  const html = computeWordDiff(original, edited);
  setEditorHTML(editor, html);
  assertEqual(getPlainText(editor), edited);
});

console.log('\n=== escapeHtml / XSS Safety Tests ===\n');

test('HTML special characters in original text are escaped', () => {
  const result = computeWordDiff('<script>alert(1)</script>', 'safe text');
  assertFalse(result.includes('<script>'), 'Should not contain raw <script> tag');
  assertTrue(result.includes('&lt;script&gt;'), 'Should contain escaped <script>');
});

test('HTML special characters in edited text are escaped', () => {
  const result = computeWordDiff('safe text', '<img onerror=alert(1)>');
  assertFalse(result.includes('<img'), 'Should not contain raw <img> tag');
  assertTrue(result.includes('&lt;img'), 'Should contain escaped <img>');
});

test('ampersands are escaped in diff output', () => {
  const result = computeWordDiff('a && b', 'a || b');
  assertTrue(result.includes('&amp;&amp;'), 'Should escape && in deletion');
  assertTrue(result.includes('||'), 'Should contain || in addition');
});

test('HTML in unchanged text is escaped', () => {
  const result = computeWordDiff('<div>hello</div>', '<div>hello</div>');
  assertEqual(result, '&lt;div&gt;hello&lt;/div&gt;');
});

console.log('\n=== computeWordDiff Edge Cases ===\n');

test('both strings empty returns empty string', () => {
  const result = computeWordDiff('', '');
  assertEqual(result, '');
});

test('single-character edit within a word', () => {
  const editor = document.getElementById('editor');
  const result = computeWordDiff('abc', 'axc');
  // diffWords treats whole words, so "abc" → "axc" is a word replacement
  setEditorHTML(editor, result);
  assertEqual(getPlainText(editor), 'axc');
  assertTrue(result.includes('class="deletion"'), 'Should mark old word as deleted');
  assertTrue(result.includes('class="addition"'), 'Should mark new word as added');
});

test('punctuation-adjacent word change', () => {
  const editor = document.getElementById('editor');
  const result = computeWordDiff('hello, world!', 'hello, there!');
  setEditorHTML(editor, result);
  assertEqual(getPlainText(editor), 'hello, there!');
  assertTrue(result.includes('class="deletion"'), 'Should have deletion');
  assertTrue(result.includes('class="addition"'), 'Should have addition');
});

test('deletion of a repeated word', () => {
  const editor = document.getElementById('editor');
  const result = computeWordDiff('the the the', 'the the');
  setEditorHTML(editor, result);
  assertEqual(getPlainText(editor), 'the the');
});

test('long identical prefix/suffix with small middle change', () => {
  const editor = document.getElementById('editor');
  const prefix = 'word '.repeat(50).trim();
  const original = prefix + ' OLD ' + prefix;
  const edited = prefix + ' NEW ' + prefix;
  const result = computeWordDiff(original, edited);
  setEditorHTML(editor, result);
  assertEqual(getPlainText(editor), edited);
  assertTrue(result.includes('class="deletion"'), 'Should mark OLD as deleted');
  assertTrue(result.includes('class="addition"'), 'Should mark NEW as added');
});

console.log('\n=== getPlainText Edge Cases ===\n');

test('addition-only markup uses fast path (no .deletion present)', () => {
  const editor = document.getElementById('editor');
  setEditorHTML(editor, 'hello <span class="addition">there</span>');
  // No .deletion nodes, so fast path (textContent) should fire
  assertEqual(getPlainText(editor), 'hello there');
});

test('comment spans mixed with deletions - includes comment text, excludes deletion', () => {
  const editor = document.getElementById('editor');
  setEditorHTML(editor, '<span class="deletion" contenteditable="false">old</span><span data-comment-id="1">commented</span> text');
  assertEqual(getPlainText(editor), 'commented text');
});

test('comment span inside addition alongside deletion', () => {
  const editor = document.getElementById('editor');
  setEditorHTML(editor, '<span class="deletion" contenteditable="false">removed</span><span class="addition"><span data-comment-id="2">added</span></span> end');
  assertEqual(getPlainText(editor), 'added end');
});

console.log('\n=== Round-Trip / Re-render Tests ===\n');

test('successive diff: extract then re-diff matches', () => {
  const editor = document.getElementById('editor');
  const original = 'The quick brown fox';
  const edited = 'A slow brown cat';

  // First diff
  const html1 = computeWordDiff(original, edited);
  setEditorHTML(editor, html1);
  const extracted = getPlainText(editor);
  assertEqual(extracted, edited);

  // Re-diff from extracted text should produce same plain text
  const html2 = computeWordDiff(original, extracted);
  setEditorHTML(editor, html2);
  assertEqual(getPlainText(editor), edited);
});

test('adding entire new lines', () => {
  const editor = document.getElementById('editor');
  const original = 'line one\nline two';
  const edited = 'line one\nline inserted\nline two';
  const html = computeWordDiff(original, edited);
  setEditorHTML(editor, html);
  assertEqual(getPlainText(editor), edited);
  assertTrue(html.includes('class="addition"'), 'Should mark inserted line as addition');
});

test('removing entire lines', () => {
  const editor = document.getElementById('editor');
  const original = 'line one\nline two\nline three';
  const edited = 'line one\nline three';
  const html = computeWordDiff(original, edited);
  setEditorHTML(editor, html);
  assertEqual(getPlainText(editor), edited);
  assertTrue(html.includes('class="deletion"'), 'Should mark removed line as deletion');
});

test('newline-only text changed', () => {
  const editor = document.getElementById('editor');
  const original = 'a\nb\nc';
  const edited = 'a\nc';
  const html = computeWordDiff(original, edited);
  setEditorHTML(editor, html);
  assertEqual(getPlainText(editor), edited);
});

test('multiple sequential diffs do not corrupt text', () => {
  const editor = document.getElementById('editor');
  const original = 'alpha beta gamma';

  // Edit 1
  const edit1 = 'alpha BETA gamma';
  setEditorHTML(editor, computeWordDiff(original, edit1));
  assertEqual(getPlainText(editor), edit1);

  // Edit 2 (from original, simulating re-render)
  const edit2 = 'alpha BETA GAMMA';
  setEditorHTML(editor, computeWordDiff(original, edit2));
  assertEqual(getPlainText(editor), edit2);

  // Edit 3 back to original
  setEditorHTML(editor, computeWordDiff(original, original));
  assertEqual(getPlainText(editor), original);
  assertFalse(editor.innerHTML.includes('class='), 'Should be clean after reverting');
});

// === Summary ===

console.log('\n=== Summary ===\n');
console.log(`Passed: ${passed}`);
console.log(`Failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
