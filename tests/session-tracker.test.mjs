import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const context = {};
vm.runInNewContext(readFileSync(new URL('../core/session-tracker.js', import.meta.url), 'utf8'), context);
const tracker = context.MaimemoSessionTracker;

const session = tracker.createSession();
const snap = () => structuredClone(session.getSummary());

// Empty state summary.
let summary = snap();
assert.equal(summary.totalReviews, 0);
assert.equal(summary.knownRate, null);
assert.equal(summary.avgSeconds, null);
assert.equal(summary.hardWordCount, 0);

// Word 1: familiar in 4s.
session.onWordEnter('1/300\u0000serendipity', 1000);
session.recordFeedback({
  wordKey: '1/300\u0000serendipity',
  word: 'serendipity',
  action: 'familiar',
  phonetic: '美 [ˌserənˈdɪpəti]',
  definition: '[名] 机缘巧合',
  now: 5000
});

// Word 2: forget in 8s -> enters hard words.
session.onWordEnter('2/300\u0000ephemeral', 6000);
session.recordFeedback({
  wordKey: '2/300\u0000ephemeral',
  word: 'ephemeral',
  action: 'forget',
  phonetic: '美 [ɪˈfemərəl]',
  definition: '[形] 短暂的，瞬息的\n转瞬即逝的',
  example: 'Fame is "ephemeral", like morning dew.',
  exampleTranslation: '名声转瞬即逝，犹如朝露。',
  now: 14000
});

// Word 3: typing error, then vague after an idle gap (> 60s should be excluded from avgSeconds).
session.onWordEnter('3/300\u0000well-known', 15000);
session.recordTypingError({
  wordKey: '3/300\u0000well-known',
  word: 'well-known',
  phonetic: '美 [ˌwel ˈnoʊn]',
  definition: '[形] 众所周知的',
  now: 19000
});
// Repeated error on the same word visit should not inflate typingErrorCount.
session.recordTypingError({
  wordKey: '3/300\u0000well-known',
  word: 'well-known',
  now: 19500
});
session.recordTypingComplete({ wordKey: '3/300\u0000well-known', word: 'well-known', hadError: true });
session.recordFeedback({
  wordKey: '3/300\u0000well-known',
  word: 'well-known',
  action: 'vague',
  now: 90000
});

// Word 4: clean typing + wellFamiliar in 6s.
session.onWordEnter('4/300\u0000ubiquitous', 91000);
session.recordTypingComplete({ wordKey: '4/300\u0000ubiquitous', word: 'ubiquitous', hadError: false });
session.recordFeedback({
  wordKey: '4/300\u0000ubiquitous',
  word: 'ubiquitous',
  action: 'wellFamiliar',
  now: 97000
});

summary = snap();
assert.equal(summary.totalReviews, 4);
assert.deepEqual(summary.counts, { familiar: 1, vague: 1, forget: 1, wellFamiliar: 1 });
assert.equal(summary.knownRate, 50);
assert.equal(summary.avgSeconds, 6, 'average seconds excludes >60s idle pauses: (4+8+6)/3 = 6');
assert.equal(summary.typedTotal, 2);
assert.equal(summary.typedCleanRate, 50);
assert.equal(summary.hardWordCount, 2);
assert.equal(summary.hardWords[0].word, 'well-known', 'most recent hard word appears first');
assert.deepEqual(summary.hardWords[0].reasons, ['typing-error']);
assert.equal(summary.hardWords[0].typingErrorCount, 1);
assert.equal(summary.hardWords[1].word, 'ephemeral');
assert.deepEqual(summary.hardWords[1].reasons, ['forget']);

// Returning to previous word and changing forget -> familiar removes it from hard words cleanly.
session.recordFeedback({
  wordKey: '2/300\u0000ephemeral',
  word: 'ephemeral',
  action: 'familiar',
  now: 98000
});
summary = snap();
assert.equal(summary.totalReviews, 4, 'updating an existing wordKey must not double-count');
assert.deepEqual(summary.counts, { familiar: 2, vague: 1, forget: 0, wellFamiliar: 1 });
assert.equal(summary.hardWordCount, 1, 'undoing forget removes word without typing errors');

// Changing it back to forget restores it; also test same word encountering both forget and typing error later.
session.recordFeedback({
  wordKey: '2/300\u0000ephemeral',
  word: 'ephemeral',
  action: 'forget',
  phonetic: '美 [ɪˈfemərəl]',
  definition: '[形] 短暂的，瞬息的\n转瞬即逝的',
  example: 'Fame is "ephemeral", like morning dew.',
  exampleTranslation: '名声转瞬即逝，犹如朝露。',
  now: 99000
});
session.recordTypingError({
  wordKey: '10/300\u0000ephemeral',
  word: 'ephemeral',
  now: 100000
});
summary = snap();
assert.equal(summary.hardWordCount, 2);
assert.equal(summary.hardWords[0].word, 'ephemeral');
assert.deepEqual(summary.hardWords[0].reasons, ['forget', 'typing-error']);

// Anki CSV formatting: BOM, directives, RFC 4180 quotes/newlines/commas, hierarchical tags.
const csv = tracker.formatAnkiCsv(summary.hardWords);
assert.ok(csv.startsWith('\uFEFF#separator:Comma\n#html:false\n#columns:Front,Back,Tags\n#tags column:3\n'));
assert.ok(csv.includes('"ephemeral","美 [ɪˈfemərəl]\n[形] 短暂的，瞬息的\n转瞬即逝的\n\nFame is ""ephemeral"", like morning dew.\n名声转瞬即逝，犹如朝露。","maimemo maimemo::forget maimemo::typing-error"'));
assert.ok(csv.includes('"well-known","美 [ˌwel ˈnoʊn]\n[形] 众所周知的","maimemo maimemo::typing-error"'));

// Plain text formatting.
assert.equal(tracker.formatPlainText(summary.hardWords), 'ephemeral\nwell-known');

// Removing single word & rollback of a rejected feedback submission.
assert.equal(session.removeHardWord('WELL-KNOWN'), true);
assert.equal(session.getSummary().hardWordCount, 1);

session.onWordEnter('11/300\u0000transient', 101000);
session.recordFeedback({
  wordKey: '11/300\u0000transient',
  word: 'transient',
  action: 'forget',
  definition: '[形] 短暂的',
  now: 105000
});
assert.equal(session.getSummary().totalReviews, 5);
assert.equal(session.getSummary().hardWordCount, 2);
assert.equal(session.rollbackFeedback('11/300\u0000transient'), true, 'rollbackFeedback must undo a rejected submission');
assert.equal(session.rollbackFeedback('11/300\u0000transient'), false, 'second rollback on same wordKey is a no-op');
assert.equal(session.getSummary().totalReviews, 4);
assert.equal(session.getSummary().hardWordCount, 1, 'rolled-back forget removes word without typing errors');

// Reset clears everything.
session.reset();
assert.equal(session.getSummary().totalReviews, 0);
assert.equal(session.getSummary().hardWordCount, 0);

console.log('session-tracker unit tests passed');
