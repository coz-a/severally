import test from 'node:test';
import assert from 'node:assert/strict';

const { runChild } = await import('../src/run.mjs');
const { POLICY } = await import('../src/policy.mjs');
const opencode = await import('../src/adapters/opencode.mjs');

const text = { type: 'text', part: { type: 'text', text: '{"summary":"three red triangles"}', time: { start: 1, end: 2 } } };
// A child that writes the events of a consultation whose one tool result is `chars` long.
const child = (/** @type {number} */ chars) => `
  const big = { type: 'tool_use', part: { type: 'tool', tool: 'read', id: 'p1', callID: 'c1',
    state: { status: 'completed', input: { path: 'workspace/0-sheet.jpg' }, metadata: { uri: 'x'.repeat(${chars}) } } } };
  process.stdout.write(JSON.stringify({ type: 'step_start', part: { type: 'step-start' } }) + '\\n');
  process.stdout.write(JSON.stringify(big) + '\\n', () =>
    process.stdout.write(${JSON.stringify(JSON.stringify(text))} + '\\n'));
`;
const run = (/** @type {number} */ chars) =>
  runChild({ command: process.execPath, args: ['-e', child(chars)], timeoutMs: 30_000, compactLine: opencode.compactLine }).done;

test('an event line longer than the capture is shrunk like any other, and the answer after it is read', async () => {
  // An image read puts the whole file, base64, on one line: 400 KB of JPEG is past the capture on its own.
  const result = await run(POLICY.output.rawCaptureMax + 200_000);
  assert.equal(result.truncated, false);
  assert.ok(result.stdout.length < 2_000, 'the tool result is not kept');
  const read = opencode.interpret(result);
  assert.equal(read.ok, true);
  assert.equal(read.ok && read.text, text.part.text);
});

test('a line past the line limit is dropped and said to be, and the lines after it are still read', async () => {
  const result = await run(POLICY.output.rawLineMax + 1);
  assert.equal(result.truncated, true);
  assert.ok(result.stdout.includes('three red triangles'));
  assert.ok(!result.stdout.includes('workspace/0-sheet.jpg'));
});
