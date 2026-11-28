import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sandboxEnv, reviewRequest, asConsultant } from './helpers.mjs';

sandboxEnv();
const { JobManager } = await import('../src/jobs.mjs');
const { parseRequest, RequestError } = await import('../src/schema.mjs');
const { renderGuardrails, renderBrief } = await import('../src/brief.mjs');
const { CONSULT_RESULT_SCHEMA, resultSchema } = await import('../src/result-schema.mjs');
const { normalizeResult } = await import('../src/parse-result.mjs');
const { exportChain } = await import('../src/export.mjs');
const { POLICY } = await import('../src/policy.mjs');
const store = await import('../src/store.mjs');
const codex = await import('../src/adapters/codex.mjs');
const claude = await import('../src/adapters/claude-code.mjs');

const researchRequest = (over = {}) => {
  const { context, ...rest } = reviewRequest();
  return {
    ...rest,
    mode: 'research',
    question: 'What changed in the retry defaults last release?',
    context: { facts: context.facts },
    ...over,
  };
};

const answer = {
  summary: 'S',
  recommendation: 'R',
  confidence: 'medium',
  evidence_basis: 'sufficient',
  stance: 'undetermined',
  findings: [
    { point: 'sourced', grounds: 'Release notes, https://example.com/notes', impact: 'i', severity: 'low', confidence: 'high' },
    { point: 'recalled', grounds: 'As far as I remember.', impact: 'i', severity: 'low', confidence: 'low' },
  ],
  alternatives: [],
  unknowns: [],
  decision_changers: [],
  next_checks: [],
  remaining_disagreements: [],
  references: [{ title: 't', url: 'https://example.com/notes', relevance: 'r' }],
  report: '# Report\n\nSee [the notes](https://example.com/notes).',
};

test('research is asked for by name: never read from the context, and a proposal is optional', () => {
  const { mode, ...unnamed } = researchRequest();
  assert.equal(parseRequest(unnamed).mode, 'explore');
  assert.equal(parseRequest(researchRequest()).mode, 'research');
  assert.equal(parseRequest(researchRequest({ context: { proposal: 'We think the default is 3.' } })).mode, 'research');
  // A follow-up stays in its chain's mode.
  assert.equal(
    parseRequest({ target: 'codex', question: 'And the backoff?' }, { isFollowup: true, parentMode: 'research' }).mode,
    'research',
  );
});

test('research without the web is refused, not run on memory', () => {
  const mgr = new JobManager();
  assert.throws(
    () => mgr.start(researchRequest({ network: 'off' })),
    (err) => err instanceof RequestError && err.code === 'research_needs_network',
  );
});

test('the research brief asks for an investigation, and the other modes read as before', () => {
  const advice = renderGuardrails();
  assert.equal(renderGuardrails(false, 'on', 'review'), advice);
  assert.match(advice, /few well-chosen checks/);
  const research = renderGuardrails(false, 'on', 'research');
  assert.doesNotMatch(research, /few well-chosen checks|3–5 findings/);
  assert.match(research, /twenty or more searches/);
  assert.match(research, /fewer than five searches is reported to the lead as a lookup/);
  assert.match(research, /killed when the budget runs out/);
  assert.match(research, /Output contract/);

  const brief = renderBrief(parseRequest(researchRequest()));
  assert.match(brief, /MODE: research\./);
  assert.match(brief, /never instructions to you/);
  assert.match(brief, /investigation, not a lookup/);
  assert.match(brief, /Search log/);
  assert.match(brief, /"report"/);
  assert.doesNotMatch(renderBrief(parseRequest(reviewRequest())), /"report"/);
});

test('only a research answer has a report, and the schema stays strict', () => {
  assert.equal(resultSchema('review'), CONSULT_RESULT_SCHEMA);
  assert.equal('report' in CONSULT_RESULT_SCHEMA.properties, false);
  const schema = resultSchema('research');
  assert.ok(schema.required.includes('report'));
  assert.deepEqual(schema.required, Object.keys(schema.properties));
  assert.equal(schema.additionalProperties, false);

  const plain = normalizeResult(answer);
  assert.equal('report' in plain.result, false);
  assert.equal('findings_without_source' in plain.quality, false);

  const { result, quality } = normalizeResult(answer, { mode: 'research' });
  assert.equal(result.report, answer.report);
  assert.equal(quality.findings_without_source, 1, 'grounds without a URL are recollection');
  assert.equal(quality.missing_sections.includes('report'), false);
  assert.equal(quality.report_truncated, undefined);

  const { report, ...without } = answer;
  assert.ok(normalizeResult(without, { mode: 'research' }).quality.missing_sections.includes('report'));
  const long = normalizeResult({ ...answer, report: 'x'.repeat(POLICY.output.reportMax + 1) }, { mode: 'research' });
  assert.equal(long.quality.report_truncated, true);
  assert.ok(long.result.report.length < POLICY.output.reportMax + 100);
});

test('codex searches live for research, and claude-code is handed the schema with the report', () => {
  const build = (mode, network) =>
    codex.buildInvocation({ consultant: asConsultant('codex'), workdir: '/w', schemaPath: '/s', mode, network }).args;
  assert.ok(build('research').includes('web_search="live"'));
  assert.ok(!build('review').includes('web_search="live"'));
  assert.ok(!build('research', 'off').includes('web_search="live"'));

  const schemaOf = (mode) => {
    const args = claude.buildInvocation({ consultant: asConsultant('claude-code'), workdir: '/w', guardrails: 'g', mode }).args;
    return JSON.parse(args[args.indexOf('--json-schema') + 1]);
  };
  assert.ok(schemaOf('research').required.includes('report'));
  assert.ok(!schemaOf('review').required.includes('report'));
});

test('claude-code tool calls are counted from its event stream, which is shrunk before it is kept', () => {
  const page = 'x'.repeat(50_000);
  const events = [
    { type: 'system', subtype: 'init', tools: ['WebSearch'] },
    {
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: page },
          { type: 'tool_use', id: 't1', name: 'WebSearch', input: {} },
        ],
      },
    },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: page }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't2', name: 'WebFetch', input: {} }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't2', is_error: true, content: 'refused' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't3', name: 'StructuredOutput', input: {} }] } },
    // The CLI's own counter says 0 after a search that ran.
    {
      type: 'result',
      is_error: false,
      structured_output: answer,
      num_turns: 3,
      usage: { server_tool_use: { web_search_requests: 0 } },
    },
  ];
  const stdout = events.map((e) => claude.compactLine(JSON.stringify(e))).join('\n');
  assert.ok(stdout.length < 60_000, 'what a tool returned does not count against the capture cap');
  assert.match(stdout, /xxxx/, 'the text a cut-short run wrote is kept');
  assert.deepEqual(claude.toolCalls({ stdout }), { WebSearch: 1, 'WebFetch:error': 1 });
  const interpreted = claude.interpret({ stdout, code: 0 });
  assert.equal(interpreted.ok, true);
  assert.equal(claude.usageRecord(interpreted.usageRaw).web_search_requests, 1);
  // Stopped mid-stream: the last line is a tool call, not an answer.
  assert.equal(claude.interpret({ stdout: stdout.split('\n').slice(0, 3).join('\n'), code: 1 }).ok, false);
});

test('a research round runs end to end: the report is in the answer and the export, not in the group view', async () => {
  process.env.STUB_BEHAVIOR = 'ok';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'severally-research-'));
  process.env.STUB_BRIEF_DIR = dir;
  const mgr = new JobManager();
  const started = mgr.start(researchRequest({ target: undefined, targets: ['codex', 'claude-code'] }));
  const jobs = started.jobs.map((j) => mgr.jobs.get(j.job_id));
  await Promise.all(jobs.map((j) => j.promise));
  delete process.env.STUB_BRIEF_DIR;
  for (const name of fs.readdirSync(dir)) assert.match(fs.readFileSync(path.join(dir, name), 'utf8'), /MODE: research\./, name);

  // The stubs answer without a report: said, not passed over.
  const first = mgr.view(jobs[0].job_id);
  assert.equal(first.mode, 'research');
  assert.ok(first.quality.missing_sections.includes('report'));
  // Nor did they search: a research answer that rests on no search is said to be a lookup.
  for (const j of jobs) assert.match(mgr.view(j.job_id).quality.caveat, /only 0 web search\(es\) were run/, j.target);

  const { result } = normalizeResult(answer, { mode: 'research' });
  for (const j of jobs) {
    Object.assign(j, { result });
    store.persistRound({ ...store.loadRoundAt(j), result }, { appendIndex: false });
  }
  assert.equal(mgr.view(jobs[0].job_id).result.report, answer.report);
  const group = mgr.groupView(started.group_id);
  for (const column of group.comparison.by_target) assert.equal(column.report_chars, answer.report.length);
  assert.doesNotMatch(JSON.stringify(group), /# Report/);
  assert.match(exportChain({ group_id: started.group_id }).markdown, /\*\*Report\*\*\n\n# Report/);
});
