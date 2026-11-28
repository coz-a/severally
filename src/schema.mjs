// Request validation. Deliberately strict: unknown keys are rejected so a
// caller cannot smuggle in model/permission/limit overrides, and every
// mode-specific protocol rule is enforced here rather than in the prompt.

import { z } from 'zod';
import path from 'node:path';
import {
  POLICY,
  CALLER_INPUTS,
  MODES,
  STANCES,
  artifactKinds,
  resolveCaller,
  availableConsultants,
  consultantAvailable,
  unavailableReason,
  brokenConsultant,
} from './policy.mjs';
import { normalizeName, resolveConsultant } from './consultants.mjs';

/** @typedef {import('./consultants.mjs').Consultant} Consultant */
/** @typedef {import('./consultants.mjs').CliId} CliId */

const L = POLICY.input;
/**
 * @param {number} max
 * @param {string} label
 */
const trimmed = (max, label) =>
  z.string().trim().min(1, `${label} must not be empty`).max(max, `${label} exceeds ${max} characters`);

export const artifactSchema = z
  .object({
    name: trimmed(L.artifactNameMax, 'artifacts[].name'),
    kind: z.enum(artifactKinds),
    language: z.string().trim().max(40).optional(),
    source: z.string().trim().max(500).optional(),
    excerpt: trimmed(L.artifactExcerptMax, 'artifacts[].excerpt'),
  })
  .strict();

// An absolute path on the machine this server runs on. Relative is refused
// rather than resolved: relative-to-what has no answer once the value has
// crossed from the lead's process into this one. Whether it exists is
// settled later, by the walk that has to stat it anyway.
const exposedPathSchema = z
  .string()
  .trim()
  .min(1, 'context.expose_paths[] must not be empty')
  .max(1_000, 'context.expose_paths[] exceeds 1000 characters')
  .refine((p) => path.isAbsolute(p), { message: 'context.expose_paths[] must be an absolute path' });

// A revision for `git diff`: a ref, a commit, or HEAD~n -- never an option.
const gitRevision = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._/~^@{}-]+$/, 'context.expose_diff.base must be a git revision (a branch, tag, commit or HEAD~n)')
  .refine((r) => !r.startsWith('-'), { message: 'context.expose_diff.base must not start with "-"' });

export const contextSchema = z
  .object({
    facts: z.array(trimmed(L.factMax, 'context.facts[]')).max(L.factsMax).optional(),
    proposal: z.string().trim().max(L.proposalMax).nullish(),
    counterpoints: z.array(trimmed(L.counterpointMax, 'context.counterpoints[]')).max(L.counterpointsMax).optional(),
    artifacts: z.array(artifactSchema).max(L.artifactsMax).optional(),
    expose_paths: z.array(exposedPathSchema).max(L.exposePathsMax).default([]),
    // The lead's uncommitted (or since-`base`) change: its diff goes in the
    // brief and the files it touches are copied, under workspace/repo/ at
    // their paths in the repository. The repository's location is not sent.
    expose_diff: z.object({ repo: exposedPathSchema, base: gitRevision.optional() }).strict().nullish(),
    // A follow-up only: copy again, as they are now, the paths the parent
    // round exposed (a directory is listed afresh, so files added since go
    // too). Left out, it is implied while every member runs the CLI and model
    // the parent round was shown them on; false keeps them back.
    expose_from_parent: z.boolean().optional(),
    // Read as the request's own: a lead often nests them beside the facts.
    constraints: z.array(trimmed(L.constraintMax, 'context.constraints[]')).max(L.constraintsMax).optional(),
    success_criteria: z.array(trimmed(L.constraintMax, 'context.success_criteria[]')).max(L.constraintsMax).optional(),
  })
  .strict();

// A consultant, by whatever the lead was told to call it: the operator's name
// for it, its CLI, its vendor, or its model ("glm", "claude opus"). Which
// consultant that is depends on the operator's config, so it is resolved in
// parseRequest, not by an enum here.
const targetSpec = z
  .string()
  .trim()
  .min(1, 'target must not be empty')
  .max(120, 'target exceeds 120 characters')
  .regex(/^[^\p{Cc}\p{Cf}]+$/u, 'target must be a single line of printable characters');

// Who asked for a consultation, as the lead reports it.
export const INITIATORS = ['user'];
export const NETWORK_MODES = ['on', 'off'];

export const requestSchema = z
  .object({
    // Exactly one of `target` (one consultant) or `targets` (ask several the
    // same question) is required on a first round; a follow-up takes its
    // parent's. parseRequest below enforces the exclusivity,
    // because zod cannot phrase that refusal usefully.
    target: targetSpec.optional(),
    targets: z.array(targetSpec).min(1).max(POLICY.maxConcurrent).optional(),
    // Identifies the host CLI making this request, if it names itself. Purely
    // an annotation input for the same-vendor caveat below: it must never
    // gate permissions, limits, rounds, or which CLI gets launched.
    caller: z.preprocess(normalizeName, z.enum(CALLER_INPUTS)).nullish(),
    // The model the host CLI is running on, if it says. Self-declared like
    // `caller`, unverifiable by the server, and used for one thing: so a
    // same-vendor caveat can say "same lineage, different model" (a Fable
    // lead asking Opus) instead of treating every same-vendor call as the
    // same head. Never gates the model launched, which comes from `target`.
    caller_model: trimmed(120, 'caller_model')
      .regex(/^[^\p{Cc}\p{Cf}]+$/u, 'caller_model must be a single line of printable characters')
      .nullish(),
    // "user" when the user asked for this consultation, as the lead reports
    // it. Self-declared and unverifiable like caller_model, and it never gates
    // anything. "offer_accepted" came from Skills before 1.13.0, which offered
    // a consultation instead of starting one; it is read as not declared
    // rather than refused, so an older Skill's consultation still starts.
    initiator: z.preprocess((v) => (v === 'offer_accepted' ? null : v), z.enum(INITIATORS).nullish()),
    // Optional: what the context holds already decides which mode it can pass
    // (see parseRequest), so a mode left out is read from it. Given, it wins.
    mode: z.enum(MODES).optional(),
    // "off" takes web search and browsing away from every consultant in this
    // round, for a brief that must not leave the machine through a URL. The
    // consultant still reads the brief and the disk; it reaches nothing else.
    network: z.enum(NETWORK_MODES).optional(),
    question: trimmed(L.questionMax, 'question').optional(),
    // Optional: most consultations state what they are after in the question
    // itself, and a second field that repeats it is friction, not information.
    objective: trimmed(L.objectiveMax, 'objective').nullish(),
    success_criteria: z.array(trimmed(L.constraintMax, 'success_criteria[]')).max(L.constraintsMax).optional(),
    constraints: z.array(trimmed(L.constraintMax, 'constraints[]')).max(L.constraintsMax).optional(),
    // prefault, not default: zod 4 returns a default as is, skipping the inner defaults (expose_paths among them).
    context: contextSchema.prefault({}),
    // Written by the lead before the consultant is launched, kept on this
    // machine, and deliberately outside `context`: everything in `context` is
    // rendered into the brief, and this must never be. It is here rather than
    // in a later call so that it cannot be written after the answer is read,
    // which is the only thing that makes it a prediction.
    prediction: z
      .object({
        expected: z.enum(STANCES).describe('the bottom line you expect to come back'),
        worry: trimmed(2000, 'prediction.worry').describe('the one thing you are most worried about, in a sentence'),
      })
      .strict()
      .nullish(),
    followup_to: z.string().trim().max(80).nullish(),
    // A failed job only, replayed by JobManager from its saved inputs.
    retry_of: trimmed(80, 'retry_of').optional(),
  })
  .strict();

/**
 * What charCount reads of a request, once parseRequest has filled in its defaults.
 * @typedef {{
 *   question: string,
 *   objective?: string | null | undefined,
 *   constraints?: string[] | undefined,
 *   success_criteria?: string[] | undefined,
 *   context: { facts: string[], counterpoints: string[], proposal?: string | null | undefined, artifacts: { name: string, excerpt: string }[] },
 * }} CountedRequest
 */

/** @typedef {'explore' | 'review' | 'debate' | 'research'} Mode */
/** @typedef {z.output<typeof requestSchema>} ValidRequest */
/** @typedef {z.output<typeof contextSchema>} ValidContext */

/**
 * A request as parseRequest returns it: validated, defaults filled in, the
 * consultant(s) resolved. `target` is the first of `targets`.
 * @typedef {Omit<
 *   ValidRequest,
 *   'question' | 'target' | 'targets' | 'caller' | 'caller_model' | 'initiator' | 'followup_to' | 'mode' | 'network' | 'success_criteria' | 'constraints' | 'context'
 * > & {
 *   target: string,
 *   question: string,
 *   targets: string[],
 *   fanout: boolean,
 *   caller: CliId | null,
 *   caller_model: string | null,
 *   initiator: string | null,
 *   followup_to: string | null,
 *   mode: Mode,
 *   network: 'on' | 'off',
 *   success_criteria: string[],
 *   constraints: string[],
 *   context: Omit<ValidContext, 'constraints' | 'success_criteria' | 'facts' | 'counterpoints' | 'artifacts' | 'proposal'> & {
 *     facts: string[],
 *     counterpoints: string[],
 *     artifacts: ValidContext['artifacts'] & {},
 *     proposal: string | null,
 *   },
 * }} ParsedRequest
 */

/**
 * parseRequest's working copy: the request as it is until the defaults are filled in.
 * `constraints` and `success_criteria` may still sit inside the context at first.
 * @typedef {ParsedRequest & { context: { constraints?: string[] | undefined, success_criteria?: string[] | undefined } }} DraftRequest
 */

/** @param {CountedRequest} req */
export function charCount(req) {
  let n = req.question.length + (req.objective?.length ?? 0);
  for (const c of req.constraints ?? []) n += c.length;
  for (const c of req.success_criteria ?? []) n += c.length;
  for (const f of req.context.facts) n += f.length;
  for (const c of req.context.counterpoints) n += c.length;
  if (req.context.proposal) n += req.context.proposal.length;
  for (const a of req.context.artifacts) n += a.excerpt.length + a.name.length;
  return n;
}

export class RequestError extends Error {
  /**
   * @param {string} message
   * @param {string} [code]
   * @param {unknown[] | Record<string, unknown>} [details]
   */
  constructor(message, code = 'invalid_request', details = undefined) {
    super(message);
    this.name = 'RequestError';
    this.code = code;
    this.details = details;
  }
}

/**
 * Validate + normalise a consult request.
 * `isFollowup` is decided by the caller (the job store resolves followup_to first);
 * `groupFollowup` when followup_to named a fan-out, whose members are the targets.
 * @param {unknown} raw
 * @param {{ isFollowup?: boolean, parentMode?: Mode | null, groupFollowup?: boolean }} [options]
 * @returns {ParsedRequest}
 */
export function parseRequest(raw, { isFollowup = false, parentMode = null, groupFollowup = false } = {}) {
  const parsed = requestSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new RequestError(`request failed validation: ${issues.join('; ')}`, 'invalid_request', issues);
  }
  // Filled in below with what the request resolves to (targets, caller, ...), so
  // until it returns it is only partly a ParsedRequest: the validated data is
  // typed as the finished shape and every field the shape adds is set before the return.
  const req = /** @type {DraftRequest} */ (parsed.data);
  if (!req.question) throw new RequestError('question is required unless retry_of replays a failed job', 'invalid_request');
  // Left without a default in the schema, so that a follow-up can tell a list
  // it left out (inherited from the round before, jobs.mjs) from one it
  // emptied on purpose: the tool layer applies the schema's defaults first.
  /** @param {'constraints' | 'success_criteria'} k */
  const hoist = (k) => {
    const inner = req.context[k];
    if (inner === undefined) return;
    if (req[k] !== undefined) {
      throw new RequestError(`pass ${k} once: at the top of the request or inside context, not both`, 'invalid_request');
    }
    req[k] = inner;
    delete req.context[k];
  };
  hoist('constraints');
  hoist('success_criteria');
  req.network ??= 'on';
  req.success_criteria ??= [];
  req.constraints ??= [];
  req.context.facts ??= [];
  req.context.counterpoints ??= [];
  req.context.artifacts ??= [];
  const hasSingle = req.target !== undefined && req.target !== null;
  const hasMany = Array.isArray(req.targets) && req.targets.length > 0;
  if (hasSingle && hasMany) {
    throw new RequestError('pass either target (one consultant) or targets (several), not both', 'invalid_request');
  }
  const listed = () =>
    availableConsultants()
      .map((c) => `${c.name} (${c.cli}, ${c.model})`)
      .join(', ') || 'none -- no consultant CLI is available here';
  if (!hasSingle && !hasMany) {
    throw new RequestError(
      `name the consultant: target: a consultant, its CLI or its model (available: ${listed()}), or targets: [...] to ask several the same question, targets: ["all"] to ask everyone`,
      'target_required',
    );
  }
  /** @type {string[]} */
  const named = hasSingle ? [req.target] : req.targets;
  const isAll = named.map((n) => normalizeName(n) === 'all');
  if (isAll.some(Boolean) && named.length > 1) {
    throw new RequestError('"all" already means every available consultant; pass it alone', 'all_mixed');
  }

  /** @type {Consultant[]} */
  let chosen;
  if (isAll[0]) {
    chosen = availableConsultants();
    if (!chosen.length) {
      throw new RequestError(
        'no consultant is available on this machine -- install one of the CLIs, or check the config file',
        'target_unavailable',
      );
    }
  } else {
    // Resolved among the reachable consultants first, so one that is off does
    // not make a name ambiguous; only a name none of them answers to is tried
    // against the rest, so a consultant that is off is refused with its reason
    // instead of looking unknown -- rather than costing a slot and failing
    // minutes later.
    const reachable = availableConsultants();
    chosen = named.map((name) => {
      let r = resolveConsultant(name, reachable, POLICY.ranking);
      if (r.none) r = resolveConsultant(name, POLICY.consultants, POLICY.ranking);
      if (r.none && brokenConsultant(name)) {
        throw new RequestError(
          `consultant ${JSON.stringify(name)} is not available: ${brokenConsultant(name)}; available: ${listed()}`,
          'target_unavailable',
        );
      }
      if (r.none) {
        throw new RequestError(`no consultant answers to ${JSON.stringify(name)}; available: ${listed()}`, 'unknown_target');
      }
      if (r.ambiguous) {
        throw new RequestError(
          `${JSON.stringify(name)} fits more than one consultant and no ranking rule decides between ` +
            `${r.ambiguous.map((c) => `${c.name} (${c.cli}, ${c.model})`).join(', ')}; name one of them`,
          'target_ambiguous',
        );
      }
      return r.consultant;
    });
    const off = [...new Set(chosen.filter((c) => !consultantAvailable(c)))];
    if (off.length) {
      throw new RequestError(
        `consultant ${off.map((c) => `${JSON.stringify(c.name)} (${unavailableReason(c)})`).join(', ')} ` +
          `is not available on this machine; available: ${listed()}`,
        'target_unavailable',
      );
    }
  }

  const unique = [...new Set(chosen.map((c) => c.name))];
  if (unique.length !== chosen.length) {
    throw new RequestError(
      'the same consultant is named twice; asking one agent the same question twice does not add independence',
      'duplicate_targets',
    );
  }
  if (isFollowup && !groupFollowup && unique.length > 1) {
    throw new RequestError(
      'a follow-up to a job continues the exchange with one consultant; name exactly one target, or pass followup_to a group_id to ask every member of that fan-out again',
      'followup_fanout_not_allowed',
    );
  }
  req.targets = unique;
  req.target = /** @type {string} */ (unique[0]); // non-empty: every name in `named` resolved to a consultant; single-target consumers (brief, history, adapters) keep working
  req.fanout = unique.length > 1;
  req.caller = resolveCaller(req.caller ?? '') ?? null;
  req.caller_model = req.caller_model ?? null;
  req.initiator = req.initiator ?? null;
  req.followup_to = req.followup_to ?? null;
  const proposal = (req.context.proposal ?? '').trim();
  req.context.proposal = proposal.length ? proposal : null;
  // A mode left out: a follow-up keeps its chain's; a first round takes the
  // one its context fits -- no proposal is explore, a proposal is review, a
  // proposal with the other side's claims is debate. Checked below like a
  // mode that was given.
  req.mode ??= parentMode ?? (!req.context.proposal ? 'explore' : req.context.counterpoints.length ? 'debate' : 'review');

  const total = charCount(req);
  if (total > L.totalCharsMax) {
    throw new RequestError(
      `request payload is ${total} characters, over the ${L.totalCharsMax} character budget; trim artifacts/facts to the passages that matter`,
      'payload_too_large',
    );
  }

  if (req.mode === 'explore' && !isFollowup && req.context.proposal) {
    throw new RequestError(
      'mode "explore" must withhold the lead\'s preferred solution on the first round: leave context.proposal empty (use mode "review" to have a proposal critiqued)',
      'explore_proposal_not_allowed',
    );
  }
  if ((req.mode === 'review' || req.mode === 'debate') && !req.context.proposal) {
    throw new RequestError(
      `mode "${req.mode}" requires context.proposal: the current proposal plus the reasoning behind it`,
      'proposal_required',
    );
  }
  if (req.mode === 'debate' && req.context.counterpoints.length === 0) {
    throw new RequestError(
      'mode "debate" requires context.counterpoints: the opposing claims as their side states them',
      'counterpoints_required',
    );
  }
  // The operator decides which consultants investigate: one whose CLI has no
  // working search, or whose quota is not for this, is left out of "all" and
  // refused by name, before it costs a seat.
  if (req.mode === 'research') {
    const forResearch = () =>
      availableConsultants()
        .filter((c) => c.research)
        .map((c) => c.name)
        .join(', ') || 'none';
    const kept = chosen.filter((c) => c.research);
    if (!isAll[0] && kept.length < chosen.length) {
      throw new RequestError(
        `consultant ${chosen
          .filter((c) => !c.research)
          .map((c) => JSON.stringify(c.name))
          .join(', ')} is not used for research (research: false in the configuration); for research: ${forResearch()}`,
        'target_unavailable',
      );
    }
    if (!kept.length) {
      throw new RequestError(
        'no available consultant is used for research: every one has research: false in the configuration',
        'target_unavailable',
      );
    }
    req.targets = kept.map((c) => c.name);
    req.target = /** @type {string} */ (req.targets[0]);
    req.fanout = req.targets.length > 1;
  }
  if (req.context.expose_from_parent && !isFollowup) {
    throw new RequestError(
      'context.expose_from_parent copies what an earlier round exposed, so it needs followup_to; name the files in context.expose_paths on a first round',
      'expose_from_parent_needs_followup',
    );
  }
  return req;
}
