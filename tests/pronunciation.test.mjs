import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyPronunciations,
  applyPronunciationsWithMap,
  validatePronunciations,
  splitPronunciationSource,
} from '../lib/pronunciation.ts';

const rule = (word, pronunciation) => ({ word, pronunciation });

test('pronunciation overrides affect only whole words, not substrings or possessives', () => {
  const source = 'Ann and ANNE met Ann’s aunt. The cat-like cat slept.';
  assert.equal(
    applyPronunciations(source, [rule('Ann', 'An'), rule('cat', 'kat')]),
    'An and ANNE met Ann’s aunt. The cat-like kat slept.',
  );
  assert.equal(
    applyPronunciations("Ann’s and Ann's", [
      rule('Ann’s', 'Anz'),
      rule("Ann's", 'Anz'),
    ]),
    'Anz and Anz',
  );
});

test('pronunciation matches are Unicode-aware and preserve surrounding punctuation', () => {
  assert.equal(
    applyPronunciations('“Café”, CAFÉ; décafé, Caféine and 𐐀Café.', [
      rule('café', 'ka-fay'),
    ]),
    '“ka-fay”, ka-fay; décafé, Caféine and 𐐀Café.',
  );
  assert.equal(
    applyPronunciations('e\u0301 and e.', [rule('e', 'ee')]),
    'e\u0301 and ee.',
  );
});

test('quotation marks and sentence dashes do not block pronunciation overrides', () => {
  const rules = [rule('Siobhan', 'shi-vawn')];
  for (const [source, expected] of [
    ['Siobhan—please read.', 'shi-vawn—please read.'],
    ['Siobhan–please read.', 'shi-vawn–please read.'],
    ['Please—Siobhan—read.', 'Please—shi-vawn—read.'],
    ['“Siobhan” spoke.', '“shi-vawn” spoke.'],
    ['‘Siobhan’ spoke.', '‘shi-vawn’ spoke.'],
    ["'Siobhan' spoke.", "'shi-vawn' spoke."],
    ['(Siobhan) spoke.', '(shi-vawn) spoke.'],
    ["'Siobhan'", "'shi-vawn'"],
  ])
    assert.equal(applyPronunciations(source, rules), expected);

  for (const source of [
    'Siobhan’s book',
    "Siobhan's book",
    'Siobhanʼs book',
    'Siobhan-Jones spoke.',
    'Siobhan‐Jones spoke.',
    'Siobhan‑Jones spoke.',
    'O’Siobhan spoke.',
    "O'Siobhan spoke.",
    'pre-Siobhan',
  ])
    assert.equal(applyPronunciations(source, rules), source);
});

test('longest phrase wins at a position, independently of rule order', () => {
  const source = 'New York is different from York and New.';
  const rules = [
    rule('New', 'Noo'),
    rule('York', 'Yawk'),
    rule('New York', 'Noo Yawk'),
  ];
  assert.equal(
    applyPronunciations(source, rules),
    'Noo Yawk is different from Yawk and Noo.',
  );
  assert.equal(
    applyPronunciations(source, rules.toReversed()),
    'Noo Yawk is different from Yawk and Noo.',
  );
});

test('multiword rules match horizontal spacing but never cross dictation phrase lines', () => {
  const source = 'Hong\u00a0 Kong and Hong\tKong.\nHong\nKong.';
  assert.equal(
    applyPronunciations(source, [rule('Hong Kong', 'Hong Gong')]),
    'Hong Gong and Hong Gong.\nHong\nKong.',
  );
});

test('pronunciation replacements are literal and do not cascade', () => {
  assert.equal(
    applyPronunciations('A+B (C) and AAB C.', [
      rule('A+B', 'C'),
      rule('C', 'see'),
    ]),
    'C (see) and AAB see.',
  );
  assert.equal(applyPronunciations('X', [rule('X', '$& dollar')]), '$& dollar');
});

test('numbers can be named without replacing digits inside longer numbers', () => {
  assert.equal(
    applyPronunciations('Read 2026, then 12026 and 20260.', [
      rule('2026', 'twenty twenty six'),
    ]),
    'Read twenty twenty six, then 12026 and 20260.',
  );
});

test('mapping covers source and spoken text exactly without mutating source or rules', () => {
  const source = 'Call Siobhan\nabout 2026.';
  const rules = [
    rule('Siobhan', 'shi-vawn'),
    rule('2026', 'twenty twenty six'),
  ];
  const savedRules = structuredClone(rules);
  const result = applyPronunciationsWithMap(source, rules);
  assert.equal(source, 'Call Siobhan\nabout 2026.');
  assert.deepEqual(rules, savedRules);
  assert.equal(result.text, 'Call shi-vawn\nabout twenty twenty six.');
  assert.equal(
    result.spans.map((s) => source.slice(s.sourceStart, s.sourceEnd)).join(''),
    source,
  );
  assert.equal(
    result.spans
      .map((s) => result.text.slice(s.spokenStart, s.spokenEnd))
      .join(''),
    result.text,
  );
  for (let i = 1; i < result.spans.length; i++) {
    assert.equal(result.spans[i - 1].sourceEnd, result.spans[i].sourceStart);
    assert.equal(result.spans[i - 1].spokenEnd, result.spans[i].spokenStart);
  }
  assert.deepEqual(
    result.spans.filter((s) => s.replacement).map((s) => s.ruleIndex),
    [0, 1],
  );
});

test('unchanged and empty passages have valid source maps', () => {
  assert.deepEqual(applyPronunciationsWithMap('', []), { text: '', spans: [] });
  assert.deepEqual(applyPronunciationsWithMap('No change.', []), {
    text: 'No change.',
    spans: [
      {
        sourceStart: 0,
        sourceEnd: 10,
        spokenStart: 0,
        spokenEnd: 10,
        replacement: false,
      },
    ],
  });
});

test('rule validation normalizes spacing and rejects ambiguity, markup and invalid input', () => {
  assert.deepEqual(validatePronunciations(undefined), []);
  assert.deepEqual(
    validatePronunciations([rule(' Hong  Kong ', ' Hong Gong ')]),
    [rule('Hong Kong', 'Hong Gong')],
  );
  for (const invalid of [
    null,
    {},
    1,
    [rule('word', '')],
    [rule('', 'sound')],
    [rule('Word', 'sound'), rule('word', 'other')],
    [rule('Hong  Kong', 'sound'), rule('hong kong', 'other')],
    [rule('word\n', 'sound')],
    [rule('word', 'line\nbreak')],
    [rule('word', 'line\u2028break')],
    [rule('word', 'hidden\u200btext')],
    [rule('word', '<phoneme>sound</phoneme>')],
    [rule('?', 'question')],
    [rule('word', '---')],
    [rule('w'.repeat(81), 'sound')],
    [rule('word', 's'.repeat(121))],
    Array.from({ length: 31 }, (_, i) => rule(`word${i}`, 'sound')),
  ])
    assert.throws(() => validatePronunciations(invalid), Error);
});

test('chunk boundaries never divide a multiword pronunciation rule', () => {
  const source = `${'word '.repeat(59)}New York City arrived early.`;
  const rules = [rule('New York City', 'Noo Yawk Sit-ee')];
  // Select a boundary that would otherwise fall between the words in the rule.
  const limit = 300;
  const chunks = splitPronunciationSource(source, limit, rules);
  assert.equal(chunks.map((chunk) => chunk.text).join(''), source);
  assert.equal(
    chunks.map((chunk) => applyPronunciations(chunk.text, rules)).join(''),
    applyPronunciations(source, rules),
  );
  assert.ok(chunks.some((chunk) => chunk.text.includes('New York City')));
  for (const chunk of chunks)
    assert.equal(
      source.slice(chunk.offset, chunk.offset + chunk.text.length),
      chunk.text,
    );
});

test('chunk budgets account for pronunciation expansion and preserve full replacements', () => {
  const source = 'We invited Siobhan and Siobhan replied.';
  const rules = [rule('Siobhan', 'shee vawn with a long pronunciation')];
  const chunks = splitPronunciationSource(source, 42, rules);
  assert.equal(chunks.map((chunk) => chunk.text).join(''), source);
  assert.equal(
    chunks.map((chunk) => applyPronunciations(chunk.text, rules)).join(''),
    applyPronunciations(source, rules),
  );
  assert.ok(
    chunks.every(
      (chunk) => applyPronunciations(chunk.text, rules).length <= 42,
    ),
  );
  const indivisible = splitPronunciationSource('New York City', 3, [
    rule('New York City', 'Noo Yawk Sit-ee'),
  ]);
  assert.deepEqual(indivisible, [{ text: 'New York City', offset: 0 }]);
});

test('chunking keeps long words intact and retains every whitespace character', () => {
  const word = 'pneumonoultramicroscopicsilicovolcanoconiosis';
  const source = `  Read\t${word}  today.\nThen rest.  `;
  const chunks = splitPronunciationSource(source, 12, []);
  assert.equal(chunks.map((chunk) => chunk.text).join(''), source);
  assert.ok(chunks.some((chunk) => chunk.text.includes(word)));
  assert.ok(chunks.every((chunk) => chunk.text.trim()));
  assert.deepEqual(splitPronunciationSource(word, 1, []), [
    { text: word, offset: 0 },
  ]);
  assert.deepEqual(splitPronunciationSource('', 10, []), []);
  for (const limit of [0, -1, 1.5, Infinity, NaN])
    assert.throws(() => splitPronunciationSource('hello', limit, []));
});

test('chunking prefers a meaningful clause boundary when it fits the budget', () => {
  const source =
    'When the lesson finished, everyone went outside to play in the garden.';
  const chunks = splitPronunciationSource(source, 48, []);
  assert.equal(chunks[0].text, 'When the lesson finished, ');
  assert.equal(chunks.map((chunk) => chunk.text).join(''), source);
});
