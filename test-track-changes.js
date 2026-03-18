// Test track changes logic with jsdom + jsdiff
// Run: npm install && node test-track-changes.js
// Keep in sync with computeWordDiff/getPlainText in index.html

const { JSDOM } = require('jsdom');
const Diff = require('diff');
const MarkdownIt = require('markdown-it');
const fs = require('fs');

const dom = new JSDOM('<!DOCTYPE html><div id="editor" contenteditable="true"></div>');
const { document, Node } = dom.window;
const markdown = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true
});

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

function canSendToClaude(hostname) {
  return hostname === '' || hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

function getPreloadedTextFromFragment(hash) {
  if (!hash || !hash.startsWith('#')) return null;
  const fragment = hash.startsWith('#') ? hash.slice(1) : hash;
  const params = new URLSearchParams(fragment);
  const text = params.get('text');
  return text && text.trim() ? text : null;
}

function scrubPreloadHashFromUrl(urlString) {
  const url = new URL(urlString);
  if (getPreloadedTextFromFragment(url.hash)) {
    url.hash = '';
  }
  return url.toString();
}

function renderMarkdownToHtml(text) {
  return markdown.render(text || '');
}

function getRenderedCommentText(text) {
  if (typeof text !== 'string') return '';

  const previewDom = new JSDOM(`<div id="rendered">${renderMarkdownToHtml(text)}</div>`);
  const previewText = previewDom.window.document.getElementById('rendered').textContent.replace(/\s+/g, ' ').trim();

  return previewText || text.replace(/\s+/g, ' ').trim();
}

function createPreviewTextSegments(container) {
  const walker = container.ownerDocument.createTreeWalker(
    container,
    dom.window.NodeFilter.SHOW_TEXT
  );

  const segments = [];
  let currentOffset = 0;
  let textNode = walker.nextNode();

  while (textNode) {
    const text = textNode.textContent;
    const startOffset = currentOffset;
    const endOffset = startOffset + text.length;
    segments.push({ node: textNode, text, startOffset, endOffset });
    currentOffset = endOffset;
    textNode = walker.nextNode();
  }

  return segments;
}

function findNextUnusedMatch(sourceText, searchText, usedRanges, preferredOffset) {
  if (!searchText) return null;

  const normalizedPreferredOffset = Math.max(0, Math.min(preferredOffset || 0, sourceText.length));
  const candidates = [];
  let index = sourceText.indexOf(searchText, 0);

  while (index !== -1) {
    const end = index + searchText.length;
    const overlaps = usedRanges.some(range => index < range.end && end > range.start);
    if (!overlaps) {
      candidates.push({ start: index, end });
    }
    index = sourceText.indexOf(searchText, index + 1);
  }

  if (candidates.length === 0) return null;

  const nextCandidate = candidates.find(candidate => candidate.start >= normalizedPreferredOffset);
  return nextCandidate || candidates[0];
}

function insertPreviewMarkerAtOffset(container, offset, commentId) {
  const segments = createPreviewTextSegments(container);

  for (const segment of segments) {
    if (offset < segment.startOffset || offset > segment.endOffset) continue;

    const localOffset = offset - segment.startOffset;
    const marker = container.ownerDocument.createElement('span');
    marker.className = 'comment-anchor-marker';
    marker.setAttribute('data-comment-anchor-id', commentId);

    if (localOffset === 0) {
      segment.node.parentNode.insertBefore(marker, segment.node);
      return true;
    }

    if (localOffset === segment.text.length) {
      segment.node.parentNode.insertBefore(marker, segment.node.nextSibling);
      return true;
    }

    const trailingNode = segment.node.splitText(localOffset);
    trailingNode.parentNode.insertBefore(marker, trailingNode);
    return true;
  }

  if (offset === 0 && container.firstChild) {
    const marker = container.ownerDocument.createElement('span');
    marker.className = 'comment-anchor-marker';
    marker.setAttribute('data-comment-anchor-id', commentId);
    container.insertBefore(marker, container.firstChild);
    return true;
  }

  return false;
}

function injectCommentAnchors(container, commentAnchors) {
  if (!commentAnchors || commentAnchors.length === 0) return;

  const anchors = [...commentAnchors]
    .filter(anchor => anchor && anchor.commentId)
    .map((anchor, index) => ({
      commentId: anchor.commentId,
      index,
      searchText: getRenderedCommentText(anchor.selectedText || anchor.text || '')
    }))
    .filter(anchor => anchor.searchText)
    .sort((a, b) => a.index - b.index || String(a.commentId).localeCompare(String(b.commentId)));

  if (anchors.length === 0) return;

  const segments = createPreviewTextSegments(container);
  const previewText = segments.map(segment => segment.text).join('');
  const usedRanges = [];
  let preferredOffset = 0;
  const matches = [];

  for (const anchor of anchors) {
    const match = findNextUnusedMatch(previewText, anchor.searchText, usedRanges, preferredOffset);
    if (!match) continue;
    matches.push({ commentId: anchor.commentId, start: match.start });
    usedRanges.push(match);
    preferredOffset = match.end;
  }

  matches.sort((a, b) => b.start - a.start);
  for (const match of matches) {
    insertPreviewMarkerAtOffset(container, match.start, match.commentId);
  }
}

function renderMarkdownWithCommentAnchors(text, commentAnchors) {
  const previewDom = new JSDOM(`<div id="preview">${renderMarkdownToHtml(text || '')}</div>`);
  const preview = previewDom.window.document.getElementById('preview');
  injectCommentAnchors(preview, commentAnchors);
  return preview.innerHTML;
}

function computeCommentTargetY(comment, index, fallbackStep = 28) {
  if (typeof comment.anchorYRaw === 'number' && typeof comment.anchorYPreview === 'number') {
    return (comment.anchorYRaw + comment.anchorYPreview) / 2;
  }
  if (typeof comment.anchorYRaw === 'number') return comment.anchorYRaw;
  if (typeof comment.anchorYPreview === 'number') return comment.anchorYPreview;
  return index * fallbackStep;
}

function layoutCommentCards(comments, boundsHeight, gap = 12) {
  if (comments.length === 0) return [];

  const laidOut = comments
    .map((comment, index) => ({
      ...comment,
      targetY: typeof comment.targetY === 'number' ? comment.targetY : computeCommentTargetY(comment, index),
      height: comment.height || 0
    }))
    .sort((a, b) => a.targetY - b.targetY || a.id - b.id);

  let previousBottom = 0;
  for (const comment of laidOut) {
    const minTop = previousBottom === 0 ? 0 : previousBottom + gap;
    comment.top = Math.max(comment.targetY, minTop);
    previousBottom = comment.top + comment.height;
  }

  if (laidOut.length > 0) {
    let maxTop = Math.max(0, boundsHeight - laidOut[laidOut.length - 1].height);
    laidOut[laidOut.length - 1].top = Math.min(laidOut[laidOut.length - 1].top, maxTop);

    for (let i = laidOut.length - 2; i >= 0; i--) {
      maxTop = Math.max(0, laidOut[i + 1].top - gap - laidOut[i].height);
      laidOut[i].top = Math.min(laidOut[i].top, maxTop);
    }
  }

  return laidOut.sort((a, b) => a.id - b.id);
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

console.log('\n=== Runtime Mode Tests ===\n');

test('localhost can send feedback to Claude', () => {
  assertTrue(canSendToClaude('localhost'));
  assertTrue(canSendToClaude('127.0.0.1'));
  assertTrue(canSendToClaude('[::1]'));
});

test('public domains cannot send feedback to Claude', () => {
  assertFalse(canSendToClaude('hmm.saddlepeaks.com'));
  assertFalse(canSendToClaude('hmm.pages.dev'));
});

console.log('\n=== Web Preload Tests ===\n');

test('fragment preload returns preloaded text', () => {
  assertEqual(
    getPreloadedTextFromFragment('#text=Hello%20from%20the%20web'),
    'Hello from the web'
  );
});

test('query preload is ignored for hosted mode', () => {
  assertEqual(getPreloadedTextFromFragment('?text=ignored'), null);
});

test('missing fragment preload returns null', () => {
  assertEqual(getPreloadedTextFromFragment('#file=.hmm_preload.txt'), null);
});

test('scrubPreloadHash removes only preload fragment state', () => {
  assertEqual(
    scrubPreloadHashFromUrl('https://hmm.saddlepeaks.com/#text=secret'),
    'https://hmm.saddlepeaks.com/'
  );
});

test('scrubPreloadHash preserves non-preload fragments', () => {
  assertEqual(
    scrubPreloadHashFromUrl('https://hmm.saddlepeaks.com/#settings'),
    'https://hmm.saddlepeaks.com/#settings'
  );
});

console.log('\n=== Markdown Preview Tests ===\n');

test('markdown preview renders headings and emphasis', () => {
  const html = renderMarkdownToHtml('# Title\n\nThis is **bold**.');
  assertTrue(html.includes('<h1>Title</h1>'), 'Should render heading');
  assertTrue(html.includes('<strong>bold</strong>'), 'Should render emphasis');
});

test('markdown preview escapes raw html', () => {
  const html = renderMarkdownToHtml('<script>alert(1)</script>');
  assertFalse(html.includes('<script>'), 'Should not render raw script tags');
  assertTrue(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'Should escape raw html');
});

test('markdown preview inserts comment anchor markers at offsets', () => {
  const html = renderMarkdownWithCommentAnchors('Alpha beta gamma', [
    { commentId: 1, selectedText: 'Alpha' },
    { commentId: 2, selectedText: 'beta' }
  ]);
  assertTrue(html.includes('data-comment-anchor-id="1"'), 'Should include first marker');
  assertTrue(html.includes('data-comment-anchor-id="2"'), 'Should include second marker');
  assertTrue(html.indexOf('data-comment-anchor-id="1"') < html.indexOf('Alpha'), 'First marker should precede first word');
  assertTrue(html.indexOf('data-comment-anchor-id="2"') < html.indexOf('beta'), 'Second marker should precede second word');
});

test('preview anchors follow rendered markdown text instead of raw markdown syntax', () => {
  const html = renderMarkdownWithCommentAnchors('# Heading\n\n- item one\n> quote', [
    { commentId: 1, selectedText: 'Heading' },
    { commentId: 2, selectedText: 'item one' },
    { commentId: 3, selectedText: 'quote' }
  ]);
  assertTrue(html.indexOf('data-comment-anchor-id="1"') < html.indexOf('Heading'), 'Heading marker should precede rendered heading text');
  assertTrue(html.indexOf('data-comment-anchor-id="2"') < html.indexOf('item one'), 'List marker should precede rendered list text');
  assertTrue(html.indexOf('data-comment-anchor-id="3"') < html.indexOf('>quote<'), 'Blockquote marker should precede rendered quote text');
});

test('preview anchors match repeated rendered text deterministically in comment order', () => {
  const html = renderMarkdownWithCommentAnchors('**repeat** and repeat', [
    { commentId: 1, selectedText: 'repeat' },
    { commentId: 2, selectedText: 'repeat' }
  ]);
  const firstMarker = html.indexOf('data-comment-anchor-id="1"');
  const secondMarker = html.indexOf('data-comment-anchor-id="2"');
  const firstRepeat = html.indexOf('repeat');
  const secondRepeat = html.indexOf('repeat', firstRepeat + 1);

  assertTrue(firstMarker < firstRepeat, 'First marker should bind to first rendered match');
  assertTrue(secondMarker < secondRepeat, 'Second marker should bind to second rendered match');
  assertTrue(firstMarker < secondMarker, 'Repeated matches should follow comment order');
});

test('preview anchoring skips unmatched selections without breaking other anchors', () => {
  const html = renderMarkdownWithCommentAnchors('Visible text only', [
    { commentId: 1, selectedText: 'missing' },
    { commentId: 2, selectedText: 'Visible' }
  ]);
  assertFalse(html.includes('data-comment-anchor-id="1"'), 'Unmatched selection should not create a marker');
  assertTrue(html.includes('data-comment-anchor-id="2"'), 'Matched selection should still create a marker');
});

console.log('\n=== Comment Layout Helper Tests ===\n');

test('target Y uses midpoint when both raw and preview anchors exist', () => {
  assertEqual(computeCommentTargetY({ anchorYRaw: 100, anchorYPreview: 140 }, 0), 120);
});

test('target Y falls back to raw, then preview, then list order', () => {
  assertEqual(computeCommentTargetY({ anchorYRaw: 80 }, 3), 80);
  assertEqual(computeCommentTargetY({ anchorYPreview: 90 }, 3), 90);
  assertEqual(computeCommentTargetY({}, 3), 84);
});

test('layout spaces overlapping comments downward', () => {
  const result = layoutCommentCards([
    { id: 1, targetY: 40, height: 50 },
    { id: 2, targetY: 50, height: 40 }
  ], 200, 12);
  assertEqual(result[0].top, 40);
  assertEqual(result[1].top, 102);
});

test('layout clamps comments within available height', () => {
  const result = layoutCommentCards([
    { id: 1, targetY: 120, height: 40 },
    { id: 2, targetY: 160, height: 40 }
  ], 180, 12);
  assertEqual(result[0].top, 88);
  assertEqual(result[1].top, 140);
});

test('layout preserves ordering for nearby target positions', () => {
  const result = layoutCommentCards([
    { id: 1, targetY: 80, height: 20 },
    { id: 2, targetY: 82, height: 20 },
    { id: 3, targetY: 84, height: 20 }
  ], 300, 8);
  assertTrue(result[0].top < result[1].top, 'First comment should stay above second');
  assertTrue(result[1].top < result[2].top, 'Second comment should stay above third');
});

test('app shell includes separate markdown preview pane', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  assertTrue(html.includes('id="markdownPreview"'), 'Expected markdown preview pane in index.html');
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
