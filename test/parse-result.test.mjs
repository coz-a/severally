import test from 'node:test';
import assert from 'node:assert/strict';
import { sandboxEnv } from './helpers.mjs';

sandboxEnv();
const { normalizeResult, extractJson, OutputError } = await import('../src/parse-result.mjs');

const full = {
  summary: 'S',
  recommendation: 'Use a bounded retry budget.',
  confidence: 'medium',
  evidence_basis: 'sufficient',
  stance: 'proceed',
  findings: [{ point: 'p', grounds: 'g', impact: 'i', severity: 'low', confidence: 'high' }],
  alternatives: [{ option: 'o', tradeoffs: 't', when_preferred: 'w' }],
  unknowns: [{ item: 'u', why_it_matters: 'w', how_to_obtain: 'h' }],
  decision_changers: [{ condition: 'c', changes_to: 'ct' }],
  next_checks: [{ check: 'c', method: 'm', expected_signal: 'e' }],
  remaining_disagreements: [],
  references: [{ title: 't', url: 'https://example.com', relevance: 'r' }],
};

test('accepts a clean structured answer', () => {
  const { result, quality } = normalizeResult(full);
  assert.equal(result.summary, 'S');
  assert.equal(result.findings.length, 1);
  assert.equal(quality.findings_without_grounds, 0);
  assert.equal(quality.unsourced, false);
  assert.deepEqual(quality.missing_sections, ['remaining_disagreements']);
});

test('mines JSON out of prose and fenced blocks', () => {
  assert.equal(extractJson('here you go:\n```json\n{"a":1}\n```\nhope that helps').a, 1);
  assert.equal(extractJson('prefix {"a":{"b":2}} suffix').a.b, 2);
  assert.equal(extractJson('no json here'), null);
});

test('rejects answers with no usable summary', () => {
  assert.throws(() => normalizeResult('just prose, no json'), OutputError);
  assert.throws(() => normalizeResult({ findings: [] }), OutputError);
  assert.throws(() => normalizeResult('[1,2,3]'), OutputError);
});

test('drops malformed list entries instead of trusting them', () => {
  const { result } = normalizeResult({
    ...full,
    findings: [{ grounds: 'orphan grounds' }, full.findings[0]],
    references: ['bare title'],
  });
  assert.equal(result.findings.length, 1);
  assert.equal(result.references[0].title, 'bare title');
});

test('unknown enum values become null rather than being coerced', () => {
  const { result } = normalizeResult({ ...full, confidence: 'very sure', evidence_basis: 'great' });
  assert.equal(result.confidence, null);
  assert.equal(result.evidence_basis, null);
});

// The stance is the consultant's own one-word bottom line. It exists so a
// fan-out can show "same finding, opposite conclusions" without anyone
// interpreting the summaries -- so it must survive normalisation verbatim,
// and an invented value must not be coerced into a real one.
test('the stance is kept as declared, and an unknown one becomes null and counts as missing', () => {
  assert.equal(normalizeResult(full).result.stance, 'proceed');
  assert.equal(normalizeResult({ ...full, stance: 'Do_Not_Proceed' }).result.stance, 'do_not_proceed');
  const { result, quality } = normalizeResult({ ...full, stance: 'strongly agree' });
  assert.equal(result.stance, null);
  assert.ok(quality.missing_sections.includes('stance'));
});

test('findings, unknowns and next_checks carry stable ids a verdict can point at', () => {
  const { result } = normalizeResult({
    ...full,
    findings: [
      { point: 'p1', grounds: 'g', impact: 'i', severity: 'high', confidence: 'high' },
      { point: 'p2', grounds: 'g', impact: 'i', severity: 'low', confidence: 'low' },
    ],
    unknowns: [{ item: 'u1', why_it_matters: 'w', how_to_obtain: 'h' }],
    next_checks: [{ check: 'c1', method: 'm', expected_signal: 'e' }],
  });
  assert.deepEqual(
    result.findings.map((f) => f.id),
    ['f1', 'f2'],
  );
  assert.deepEqual(
    result.unknowns.map((u) => u.id),
    ['u1'],
  );
  assert.deepEqual(
    result.next_checks.map((c) => c.id),
    ['c1'],
  );
  // The id is assigned once, when the answer is parsed, and travels with the
  // stored result -- so f2 names the same finding every time it is read back.
  assert.equal(result.findings[1].point, 'p2');
});

test('ids are not read from the consultant: it does not get to renumber its own findings', () => {
  const { result } = normalizeResult({
    ...full,
    findings: [{ id: 'f99', point: 'p', grounds: 'g', impact: 'i', severity: 'low', confidence: 'low' }],
  });
  assert.equal(result.findings[0].id, 'f1');
});

test('a list cut to its limit says how long it had been', () => {
  const n = 45;
  const { result, quality } = normalizeResult({
    ...full,
    findings: Array.from({ length: n }, (_, i) => ({ point: `p${i}`, grounds: 'g' })),
  });
  assert.equal(result.findings.length, 30);
  assert.deepEqual(quality.list_truncated, { findings: n });
  assert.equal('list_truncated' in normalizeResult(full).quality, false);
});

test('an answer no object can be read from keeps why the parser stopped and both of its ends', () => {
  const cut = `{"summary":"${'x'.repeat(3000)}","stance":"proceed","findings":[{"point":"the last thing written`;
  assert.throws(
    () => normalizeResult(cut),
    (err) => {
      assert.equal(err.message, 'consultant did not return a JSON object');
      assert.match(err.detail, /^Unterminated string/);
      assert.match(err.detail, /\| 3\d\d\d chars \|/);
      assert.ok(err.detail.endsWith('the last thing written'));
      assert.ok(err.detail.length < 1200, 'fits what the record keeps');
      return true;
    },
  );
  assert.throws(
    () => normalizeResult('I will read the files first.'),
    (err) => /^no "\{" in the answer/.test(err.detail),
  );
});
