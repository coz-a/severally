import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { sandboxEnv, reviewRequest } from './helpers.mjs';

// POLICY freezes at first import, so the consultants are in place before it.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'severally-research-model-'));
const cfgFile = path.join(dir, 'config.json');
fs.writeFileSync(
  cfgFile,
  JSON.stringify({
    consultants: {
      gpt: { cli: 'codex', model: 'gpt-6-astra', research_model: 'gpt-6.1-sol' },
      opus: { cli: 'claude-code', model: 'claude-opus-5-5' },
    },
  }),
);
sandboxEnv({ SEVERALLY_CONFIG: cfgFile });
const { JobManager } = await import('../src/jobs.mjs');
const { buildConsultants, forMode } = await import('../src/consultants.mjs');
const { limitsSummary, consultantByName } = await import('../src/policy.mjs');

const research = (over = {}) => {
  const { context, ...rest } = reviewRequest();
  return { ...rest, target: 'gpt', mode: 'research', context: { facts: context.facts }, ...over };
};

const run = async (mgr, request) => {
  process.env.STUB_BEHAVIOR = 'ok';
  const argvOut = path.join(dir, 'argv.json');
  process.env.STUB_ARGV_OUT = argvOut;
  const started = mgr.start(request);
  await mgr.jobs.get(started.job_id).promise;
  delete process.env.STUB_ARGV_OUT;
  const argv = JSON.parse(fs.readFileSync(argvOut, 'utf8'));
  return { view: mgr.view(started.job_id), model: argv[argv.indexOf('-m') + 1] };
};

test('a research round runs research_model; advice on the same consultant runs model', async () => {
  const mgr = new JobManager();
  const advice = await run(mgr, reviewRequest({ target: 'gpt' }));
  assert.equal(advice.model, 'gpt-6-astra');
  assert.equal(advice.view.model, 'gpt-6-astra');

  const first = await run(mgr, research());
  assert.equal(first.model, 'gpt-6.1-sol');
  assert.equal(first.view.model, 'gpt-6.1-sol', 'the record names the model that answered');

  // A follow-up keeps the chain's mode, and with it the model.
  const next = await run(mgr, { followup_to: first.view.job_id, question: 'And the backoff?' });
  assert.equal(next.view.mode, 'research');
  assert.equal(next.model, 'gpt-6.1-sol');
});

test('a consultant without research_model researches on its model', async () => {
  const opus = consultantByName('opus');
  assert.equal(forMode(opus, 'research'), opus);
  assert.equal(forMode(consultantByName('gpt'), 'review').model, 'gpt-6-astra');
  assert.equal(forMode(undefined, 'research'), undefined);
});

test('the research model is shown where the models are listed', () => {
  const limits = limitsSummary();
  assert.equal(limits.models.gpt, 'gpt-6-astra');
  assert.deepEqual(limits.research_models, { gpt: 'gpt-6.1-sol' });
});

test('research_model must be a non-empty string', () => {
  const problemsFor = (research_model) =>
    buildConsultants({ consultants: { x: { cli: 'codex', model: 'gpt-6-astra', research_model } } }).problems.join('\n');
  assert.match(problemsFor(5), /research_model: must be a string/);
  assert.match(problemsFor('  '), /research_model: must not be empty/);
  assert.equal(problemsFor('gpt-6.1-sol'), '');
});
