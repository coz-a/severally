// Codex CLI adapter.
//
// Isolation applied here, not left to the parent's configuration:
//   --ignore-user-config  ~/.codex/config.toml is not read, so the user's MCP
//                         servers (severally included) and plugins never
//                         load in the consultant -- this is the recursion barrier.
//   --ignore-rules        no user/project execpolicy rules.
//   default_permissions   a permission profile in place of `-s read-only`
//                         (which, when also given, wins and drops the
//                         profile): the whole disk read-only, the shell's
//                         network off, and the protected paths unreadable.
//                         Verified against codex 0.163 on Linux (bubblewrap),
//                         2026-10-17: writes "Read-only file system", curl
//                         cannot resolve, ~/.ssh and ~/.codex/auth.json
//                         "Permission denied". Not yet run on macOS / Windows.
//                         Limits, both Linux: a denied directory becomes an
//                         empty mount. Credential directories, including
//                         ~/.codex, are denied whole when the executable lives
//                         elsewhere. A protected root containing the executable
//                         is denied entry by entry; its executable entry
//                         (normally packages/) remains readable for re-execution.
//                         A denied file that is replaced by
//                         rename while the consultation runs is readable again
//                         -- the kernel drops a bind mount whose file the host
//                         replaces (mount_namespaces(7)), so this holds for
//                         every file-level entry, ~/.claude.json (seen) and
//                         ~/.codex/auth.json on a token refresh alike;
//                         directory entries are not affected. File-name rules
//                         (.env anywhere) cannot be expressed: an unrooted
//                         `**` glob is refused.
//   windows.sandbox="mxc"  Windows only. The unelevated restricted-token
//                         sandbox cannot enforce deny-read entries and refuses
//                         to run ("cannot enforce deny-read restrictions
//                         directly"); --ignore-user-config drops the user's
//                         own setting, so it is set here. MXC first: where the
//                         elevated sandbox's user could not reach the working
//                         directory, every command failed to start (Windows
//                         error 267, access denied) and the consultant never
//                         read a file. Where MXC cannot be prepared, the
//                         consultation is re-run once with "elevated", which
//                         the rest of this server process then keeps
//                         (fallBackFromMxc). The first elevated run may ask
//                         for administrator approval of Codex's setup.
//   features.hooks=false  no hook inheritance. Until codex 0.166 this was
//                         hooks.enabled=false; 0.177.4 refuses that key
//                         ("unknown configuration field `hooks.enabled`") and
//                         no consultation started (2026-12-13). The feature
//                         flag is accepted by both, and `codex -c
//                         features.hooks=false features list` shows hooks off.
//   agents.enabled=false  no sub-agent tools. Codex enables them by default and
//                         --ignore-user-config keeps that default: on
//                         2026-10-17 (codex 0.163) a consultant spawned a
//                         sub-agent without this, and had no spawn tool with it.
//   shell_environment_policy.inherit="core"  child shell gets only the core
//                         variables (PATH, HOME, USER, SHELL, LANG ...), none
//                         of the parent's keys. "none" also dropped PATH, and
//                         every command failed with "cat: command not found"
//                         (seen in consultations on 2026-10-17). `.set` has to
//                         put the recursion marker back: without it, anything Codex launches from
//                         its shell would not see SEVERALLY_ACTIVE=1 and
//                         would not be refused by the guard in server.mjs.
//                         Verified offline against codex 0.153.4:
//                           codex sandbox -c 'shell_environment_policy.inherit="none"' \
//                             -c 'shell_environment_policy.set={SEVERALLY_ACTIVE="1"}' -- env
//                         prints SEVERALLY_ACTIVE=1 and nothing else
//                         inherited (without `.set`, the marker is absent).
//   --ephemeral           the brief is not persisted into the user's session store.
//   tools.web_search=true search/browse stays available (server-side tool).
//                         With the request's network off: tools.web_search=false
//                         plus web_search="disabled" -- codex 0.163 kept
//                         searching with the first alone (2026-10-17). The
//                         read-only sandbox already blocks the shell's network.
//   web_search="live"     research only: left alone, a sandboxed run searches
//                         Codex's cached index, which is not what a question
//                         about last week needs. `codex exec` has no --search.

import fs from 'node:fs';
import path from 'node:path';
import { POLICY, protectedRoots, codexExitGraceMs } from '../policy.mjs';
import { findCommand } from '../platform.mjs';
import { classifyMessage } from '../failures.mjs';

/** @typedef {import('../run.mjs').BuildRequest} BuildRequest */
/** @typedef {import('../run.mjs').ChildResult} ChildResult */
/** @typedef {import('../run.mjs').Invocation} Invocation */
/** @typedef {import('../run.mjs').Interpreted} Interpreted */
/** @typedef {import('../run.mjs').UsageRecord} UsageRecord */
/** @typedef {import('../run.mjs').Boundary} Boundary */

export const FORBIDDEN_FLAGS = [
  '--dangerously-bypass-approvals-and-sandbox',
  '--dangerously-bypass-hook-trust',
  '--add-dir',
  '--approve-for-me',
];

// Refused in the operator's config `args` on top of FORBIDDEN_FLAGS and every
// flag buildInvocation already sets: long aliases of those (so `--sandbox`
// cannot replace the permission profile, nor `--config` any `-c` above), a profile or
// feature switch that could re-enable what --ignore-user-config drops, and
// the modes that leave the read-only sandbox.
export const RESERVED_FLAGS = [
  '-s',
  '--sandbox',
  '--config',
  '--cd',
  '--model',
  '--output-last-message',
  '--profile',
  '-p',
  '--enable',
  '--full-auto',
  '--worktree',
  '--cyber-access-program',
];

const PROFILE = 'severally';

// ponytail: remembered per server process; a restart tries MXC again.
let windowsSandbox = 'mxc';

// The standalone installer puts the executable in ~/.codex/packages, so this
// placement is the usual one and a consultation runs from it. `status` says
// what it costs: that root is then denied entry by entry (see
// filesystemPermissions), and an entry made after launch is not on the list.
export function placementNote() {
  const command = findCommand(POLICY.clis.codex.cli);
  if (!command) return null;
  let executable;
  try {
    executable = fs.realpathSync.native(command);
  } catch {
    return 'Codex executable placement could not be resolved, so whether it is inside a protected credential root is unknown.';
  }
  for (const root of protectedRoots()) {
    if (root.includes('*')) continue;
    let canonical;
    try {
      canonical = fs.realpathSync.native(root);
    } catch {
      continue;
    }
    const relative = path.relative(canonical, executable);
    if (relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
      return 'Codex executable is inside a protected root (the standalone install under ~/.codex/packages is): the entries already there are denied one by one, and new files made there during a consultation may be readable.';
  }
  return null;
}

/** @param {string} dir @returns {string[]} */
const listDir = (dir) => {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
};

// A running Codex (desktop app, IDE extension) keeps its empty
// .codex-provisioning-<id>.guard open, and the MXC launcher cannot put a deny
// entry on a held file: every consultation then failed before its session
// started with "CreateProcessSecurityEnvironment failed (HRESULT = 0x80070020)"
// (codex 0.166.0, 2026-12-13; leaving that one entry out let the same profile
// launch). Whether a guard is held cannot be told from here -- it opens for
// reading and writing either way -- so every empty one is left out on Windows.
// An empty file has nothing to read; one with content is still denied.
/** @param {string} file */
function heldGuard(file) {
  if (process.platform !== 'win32' || !/^\.codex-provisioning-[^/]*\.guard$/.test(path.posix.basename(file))) return false;
  try {
    const stat = fs.statSync(file);
    return stat.isFile() && stat.size === 0;
  } catch {
    return false;
  }
}

/**
 * The profile's filesystem table, as TOML: everything readable, the protected
 * roots not. The profile has no wildcard, so a `*` segment (jobs/<id>/home) is
 * expanded to what exists at launch. A protected root containing the executable
 * is listed entry by entry, retaining the executable entry (normally packages/).
 * These lists are snapshots: an entry created after launch is not covered.
 * Other credential directories, including ~/.codex, are denied whole.
 */
export function filesystemPermissions() {
  // A path that does not exist at launch cannot be masked: a homes/<id> made
  // by a concurrent agy or OpenCode consultation was readable (verified).
  fs.mkdirSync(path.join(POLICY.home, 'homes'), { recursive: true, mode: 0o700 });
  // Relocated credential stores can be denied as whole directories when the
  // CLI executable lives elsewhere. If an operator also moved the binary
  // into one, retain only its containing entry so the sandbox can re-exec.
  let executable = findCommand(POLICY.clis.codex.cli);
  try {
    if (executable) executable = fs.realpathSync.native(executable).replaceAll('\\', '/');
  } catch {
    /* leave resolution failures to the normal launch diagnostic */
  }
  // Use each canonical root once. Masking both a symlink and its target can
  // make Linux bubblewrap fail to construct the second mount after the first
  // has hidden its destination. Canonical paths also preserve executable
  // exceptions through macOS temporary roots and Windows short-path aliases.
  const roots = protectedRoots().map((p) => {
    try {
      return fs.realpathSync.native(p).replaceAll('\\', '/');
    } catch {
      /* missing roots and wildcard paths retain their literal spelling */
      return p;
    }
  });
  const denied = [...new Set(roots)].flatMap((p) => {
    const relative = executable ? path.relative(p, executable) : null;
    const executableEntry =
      relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
        ? relative.split(path.sep)[0]
        : null;
    if (executableEntry)
      return listDir(p)
        .filter((n) => n !== executableEntry)
        .map((n) => `${p}/${n}`)
        .filter((q) => !heldGuard(q));
    const star = p.indexOf('/*/');
    // Codex on Windows creates a missing denied path as a directory before
    // applying its ACE, and the ACE outlives the run: an absent ~/.npmrc or
    // ~/.git-credentials would come back as a directory the user's tools
    // cannot read as a file. Pass only what exists there.
    if (star === -1) return process.platform === 'win32' && !fs.existsSync(p) ? [] : [p];
    const [parent, rest] = [p.slice(0, star), p.slice(star + 3)];
    return listDir(parent)
      .map((n) => `${parent}/${n}/${rest}`)
      .filter((q) => fs.existsSync(q));
  });
  return `{ ":root" = "read", ${denied.map((p) => `${JSON.stringify(p)} = "none"`).join(', ')} }`;
}

/**
 * @param {BuildRequest} req
 * @returns {Invocation}
 */
export function buildInvocation({ workdir, schemaPath, consultant, network = 'on', mode = null }) {
  const t = POLICY.clis.codex;
  const chosen = consultant.model;
  const lastMessagePath = path.join(workdir, '..', 'last-message.json');
  const args = [
    'exec',
    '--json',
    '--color',
    'never',
    '-m',
    chosen,
    '-c',
    `model_reasoning_effort="${consultant.effort ?? 'high'}"`,
    '-c',
    `tools.web_search=${network !== 'off'}`,
    ...(network === 'off' ? ['-c', 'web_search="disabled"'] : mode === 'research' ? ['-c', 'web_search="live"'] : []),
    '-c',
    'features.hooks=false',
    '-c',
    'agents.enabled=false',
    '-c',
    'shell_environment_policy.inherit="core"',
    '-c',
    'shell_environment_policy.set={SEVERALLY_ACTIVE="1"}',
    '--ignore-user-config',
    '--ignore-rules',
    '--skip-git-repo-check',
    '--ephemeral',
    '-c',
    `default_permissions="${PROFILE}"`,
    '-c',
    `permissions.${PROFILE}.filesystem=${filesystemPermissions()}`,
    ...(process.platform === 'win32' ? ['-c', `windows.sandbox="${windowsSandbox}"`] : []),
    '-C',
    workdir,
    '--output-schema',
    schemaPath,
    '-o',
    lastMessagePath,
    '-',
  ];
  return { command: t.cli, args, lastMessagePath, model: chosen };
}

/**
 * One JSONL event from `codex exec --json`, or the item inside it; the CLI
 * controls both, so every field is optional.
 * @typedef {object} CodexItem
 * @property {unknown} [type]
 * @property {unknown} [text]
 * @property {unknown} [message]
 * @property {unknown} [usage]
 * @property {unknown} [status]
 * @property {unknown} [exit_code]
 * @property {unknown} [aggregated_output]
 * @typedef {CodexItem & { error?: { message?: unknown }, item?: CodexItem }} CodexEvent
 */

/**
 * @param {CodexItem | null | undefined} node
 * @param {Record<string, number>} acc
 * @returns {void}
 */
function walkUsage(node, acc) {
  if (!node || typeof node !== 'object') return;
  if (node.usage && typeof node.usage === 'object') {
    const u = node.usage;
    for (const [k, v] of Object.entries(u)) {
      if (typeof v === 'number') acc[k] = Math.max(acc[k] ?? 0, v);
    }
  }
  for (const v of Object.values(node)) if (v && typeof v === 'object') walkUsage(v, acc);
}

/**
 * Parse the JSONL event stream `codex exec --json` writes to stdout.
 * @param {Partial<ChildResult> & { lastMessageText?: string }} run
 * @returns {Interpreted}
 */
export function interpret({ stdout, stderr, code, lastMessageText }) {
  const events = parseEvents(stdout);
  const errorEvents = events.filter((e) => e.type === 'error' || e.type === 'turn.failed');
  /** @type {Record<string, number>} */
  const usage = {};
  for (const e of events) walkUsage(e, usage);

  let text = (lastMessageText || '').trim();
  if (!text) {
    // Fall back to the last assistant message carried in the event stream.
    for (const e of events.toReversed()) {
      if (text) break;
      const item = e.item ?? e;
      const candidate =
        (item && item.type && String(item.type).includes('agent_message') && (item.text ?? item.message)) ||
        (e.type === 'item.completed' && item && (item.text ?? item.message)) ||
        null;
      if (typeof candidate === 'string' && candidate.trim()) text = candidate.trim();
    }
  }

  const errorMsg = errorEvents.map((e) => e.message ?? e.error?.message ?? JSON.stringify(e)).join(' | ');
  // An error the turn recovered from (the stream still ends in
  // turn.completed, with an answer) does not throw the answer away; the lead
  // is told about it instead. A turn that ends in turn.failed has failed,
  // whatever text it left behind.
  const recovered = errorEvents.length > 0 && Boolean(text) && events.at(-1)?.type === 'turn.completed';
  if (errorEvents.length && !recovered) {
    return { ok: false, failureKind: classifyMessage(errorMsg), message: errorMsg, usageRaw: usage, events: events.length };
  }
  if (!text) {
    const msg = (stderr || '').trim() || `codex exited with code ${code} and produced no final message`;
    return {
      ok: false,
      failureKind: code === 0 ? 'invalid_output' : classifyMessage(msg),
      message: msg,
      usageRaw: usage,
      events: events.length,
    };
  }
  return {
    ok: true,
    text,
    usageRaw: usage,
    events: events.length,
    recoveredError: recovered ? { failureKind: classifyMessage(errorMsg), message: errorMsg } : null,
  };
}

/**
 * What this consultation has done so far. Codex already runs with `exec --json`,
 * so its event stream is there for the reading -- no flag change and no parser
 * change, only a use for events we were otherwise discarding.
 * @param {{ stdout?: string }} run
 * @returns {string | null}
 */
export function progress({ stdout }) {
  const items = [];
  for (const line of (stdout || '').split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      const e = JSON.parse(t);
      if (typeof e?.type === 'string' && e.type.startsWith('item.')) items.push(e);
    } catch {
      /* a partial line, e.g. when the child was killed mid-write */
    }
  }
  if (!items.length) return null;
  const last = items[items.length - 1];
  const kind = last.item?.type ?? last.type;
  return `${items.length} item event(s), last was ${kind}`;
}

/** @param {string | undefined} stdout @returns {CodexEvent[]} */
function parseEvents(stdout) {
  /** @type {CodexEvent[]} */
  const events = [];
  for (const line of (stdout || '').split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      events.push(JSON.parse(t));
    } catch {
      /* a partial line */
    }
  }
  return events;
}

/**
 * How long Codex may stay alive after this line, or null. Its turn is over
 * once turn.completed (or turn.failed) is out; a process that then does not
 * exit would otherwise hold a finished answer until the budget ran out.
 * @param {string} line
 * @returns {number | null}
 */
export function settleAfter(line) {
  if (!line.includes('"turn.')) return null;
  try {
    const type = JSON.parse(line)?.type;
    return type === 'turn.completed' || type === 'turn.failed' ? codexExitGraceMs() : null;
  } catch {
    return null;
  }
}

const MXC_FAILURE = /failed to prepare MXC sandbox|MXC is unavailable|MXC sandbox execution requires/i;

/**
 * Whether this run was launched with the MXC sandbox and Codex could not
 * prepare it; if so, later launches use the elevated sandbox. Only Codex's own
 * messages are looked at -- an error event, a command that never started, its
 * stderr -- never a command's output, which may be a file that quotes them.
 * @param {{ stdout?: string, stderr?: string }} run
 * @returns {boolean}
 */
export function fallBackFromMxc({ stdout, stderr }) {
  if (process.platform !== 'win32' || windowsSandbox !== 'mxc') return false;
  const messages = parseEvents(stdout).map((e) =>
    e.type === 'error' || e.type === 'turn.failed'
      ? String(e.message ?? e.error?.message ?? '')
      : e.item?.type === 'command_execution' && notStarted(e.item)
        ? String(e.item.aggregated_output ?? '')
        : '',
  );
  if (![...messages, stderr ?? ''].some((m) => MXC_FAILURE.test(m))) return false;
  windowsSandbox = 'elevated';
  return true;
}

// On Windows a command the sandbox could not launch ends failed with
// exit_code -1 and Codex's own message as its output ("Failed to create
// unified exec process: CreateProcessWithLogonW failed: 267"); it read nothing.
/** @param {CodexItem} item */
const notStarted = (item) => item.status === 'failed' && item.exit_code === -1;

/**
 * The calls that can read a file. Codex reads through its shell, and a command
 * that exits non-zero (an rg with no match) still looked, so failed ones count;
 * one that never started is `command_execution:not_started`, and does not.
 * ponytail: any command counts, an ls as much as a cat, so this catches an
 * answer given without looking at all, not one that skipped a file; telling
 * them apart would mean parsing the command line.
 */
export const FILE_READ_TOOLS = ['command_execution', 'command_execution:error'];

/**
 * Tool calls seen in the event stream, counted by item type (and by tool for
 * MCP and collaboration calls, which is where a sub-agent spawn shows up);
 * `:error` when the item ended failed or declined, `:not_started` for a
 * command the sandbox could not launch.
 * @param {{ stdout?: string }} run
 * @returns {Record<string, number>}
 */
export function toolCalls({ stdout }) {
  /** @type {Map<unknown, string>} */
  const seen = new Map();
  for (const line of (stdout || '').split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    let e;
    try {
      e = JSON.parse(t);
    } catch {
      continue;
    }
    const item = e?.item;
    if (!item?.type || !['item.started', 'item.completed'].includes(e.type)) continue;
    if (['agent_message', 'reasoning', 'error'].includes(item.type)) continue;
    const base = item.tool ? `${item.type}:${item.tool}` : item.type;
    const name =
      item.type === 'command_execution' && notStarted(item)
        ? `${base}:not_started`
        : item.status === 'failed' || item.status === 'declined'
          ? `${base}:error`
          : base;
    seen.set(item.id ?? `${name}#${seen.size}`, name);
  }
  return [...seen.values()].reduce((/** @type {Record<string, number>} */ o, n) => ({ ...o, [n]: (o[n] ?? 0) + 1 }), {});
}

/**
 * The shell commands the consultant ran, one per item id (a command is
 * reported when it starts and again when it ends), without the `bash -lc`
 * wrapper Codex puts around them. The item's output is never read: it holds
 * the files' contents.
 * @param {{ stdout?: string }} run
 * @returns {string[]}
 */
export function toolInputs({ stdout }) {
  /** @type {Map<unknown, string>} */
  const seen = new Map();
  for (const line of (stdout || '').split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    let e;
    try {
      e = JSON.parse(t);
    } catch {
      continue;
    }
    const item = e?.item;
    if (item?.type === 'command_execution' && typeof item.command === 'string')
      seen.set(item.id ?? `#${seen.size}`, item.command.replace(/^\/\S*\/(?:ba|z)?sh -lc '([\s\S]*)'$/, '$1'));
  }
  return [...seen.values()];
}

/**
 * @param {unknown} raw the usage figures interpret collected from the event stream
 * @returns {UsageRecord}
 */
export function usageRecord(raw) {
  // interpret's usageRaw is the Record<string, number> walkUsage filled (or null).
  const u = /** @type {Record<string, number>} */ (raw ?? {});
  /** @param {...string} names */
  const pick = (...names) => {
    for (const n of names) {
      const v = u[n];
      if (typeof v === 'number') return v;
    }
    return null;
  };
  return {
    input_tokens: pick('input_tokens', 'prompt_tokens'),
    cached_input_tokens: pick('cached_input_tokens', 'cache_read_input_tokens'),
    output_tokens: pick('output_tokens', 'completion_tokens'),
    total_tokens: pick('total_tokens'),
    cost_usd: null, // Codex CLI does not report a cost; do not guess one.
    web_search_requests: null,
  };
}

/**
 * What this consultant was launched with, read off the invocation: the
 * boundary record kept beside each answer. Facts about the launch, not a
 * claim about what the consultant did.
 * @param {{ args: string[] }} launch
 * @returns {Boundary}
 */
export function boundary({ args }) {
  const windows = args.find((a) => a.startsWith('windows.sandbox='));
  return {
    reads: 'whole disk except the protected paths (permission profile)',
    shell: `permission profile: commands run, writes and shell network blocked${
      windows ? ` (Windows sandbox: ${windows.slice('windows.sandbox='.length).replaceAll('"', '')})` : ''
    }`,
    web: args.includes('tools.web_search=true'),
    writes: false,
    mcp: false,
    protected_paths: args.some((a) => a.startsWith(`permissions.${PROFILE}.filesystem=`))
      ? 'denied by path (permission profile), including recognized configured credential locations; ' +
        'credential directories including ~/.codex are denied whole when the CLI executable lives elsewhere; ' +
        'roots containing the executable are listed at launch with its entry (normally packages/) left readable; ' +
        'new entries in those listed roots and later legacy job homes are not covered; ' +
        'file names such as .env anywhere are not denied; on Linux an individually denied file replaced by rename ' +
        'during the run is readable'
      : 'not enforced',
    tools: null,
  };
}
