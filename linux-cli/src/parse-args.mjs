const VALUE_FLAGS = new Set([
  '--format', '--config', '--data-dir', '--workspace', '--timeout-ms', '--prompt', '--prompt-file',
  '--execution-mode', '--approval-mode', '--provider-id', '--provider', '--protocol', '--preset', '--endpoint', '--api-key-env', '--session-header', '--model', '--vision-model', '--reasoning-effort', '--thread-id',
  '--title', '--tool', '--input', '--output', '--from', '--strategy',
  '--run-id', '--reason', '--status', '--limit', '--before',
  '--record-type', '--record-id', '--memory-id', '--statement',
  '--source-event-ids', '--supersedes-memory-id', '--access-mode', '--session-id',
  '--skill-id', '--name', '--description', '--instructions', '--instructions-file',
  '--matches', '--roles', '--enabled', '--source', '--file', '--markdown', '--skills-dir',
  '--council-id', '--councils-dir', '--rounds', '--model-diversity', '--model-ids',
  '--chair-model-id', '--chair-model-tier', '--experts', '--experts-file',
  '--connector-id', '--connector-type', '--template', '--base-url', '--url', '--transport',
  '--command', '--args', '--cwd', '--env', '--secret-env', '--headers',
  '--auth-type', '--secret-ref', '--secret-value', '--header-name',
  '--default-owner', '--default-repo', '--health-path', '--allow-write',
  '--read-only-tools', '--allowed-tools', '--connectors-config', '--config-json',
  '--schedule-id', '--schedule-kind', '--cron', '--time-of-day', '--days-of-week',
  '--interval-minutes', '--run-at', '--timezone', '--thread-mode', '--catch-up-policy',
  '--schedules-path', '--interval-ms',
  '--qrcode', '--to-user-id', '--context-token', '--allowed-users', '--wechat-config', '--remote-approval', '--image',
  '--message-key', '--poller-owner', '--text', '--error',
  '--ticket-id', '--thread-key', '--channel', '--actor', '--conversation-id',
  '--router-model', '--worker-model', '--max-workers', '--isolation-mode',
  '--allowed-paths', '--allowed-capabilities', '--allowed-commands',
  '--heartbeat-timeout-ms', '--max-duration-ms', '--superagent-db', '--superagent-config',
  '--wechat-bridge', '--github-bridge', '--github-connector-id', '--github-repos', '--github-mention', '--github-auto-comment',
  '--bot-id', '--handle', '--room-id', '--room-kind', '--bot-ids', '--handoff-policy', '--max-handoff-depth',
  '--invite-code', '--display-name', '--sender-name', '--reply-to', '--routine-id', '--demonstration',
  '--steps-json', '--trigger-phrases', '--space-id', '--space-kind', '--content', '--items-json',
  '--checkin-id', '--memory-scope', '--field-tag', '--shareable-fields', '--specialty-keywords',
  '--bothub-db', '--bothub-config'
]);
const BOOLEAN_FLAGS = new Set(['--help', '--version', '--quiet', '--verbose', '--resume', '--force-resume', '--strict-recovery', '--apply', '--verification-only', '--overwrite', '--disabled', '--clear-secret', '--strict-lease-commands', '--unbound-project', '--full', '--rsi-summary', '--list-errors', '--set-active', '--dry-run', '--offline-router', '--spawn-now', '--offline-bot', '--repl', '--interactive', '--stream']);
const SHORT_FLAG_ALIASES = Object.freeze({
  '-h': '--help',
  '-v': '--version',
  '-V': '--version',
  '-i': '--interactive'
});
const MAX_TIMEOUT_MS = 2_147_483_647;

const camel = (flag) => flag.slice(2).replace(/-([a-z])/gu, (_, letter) => letter.toUpperCase());

export function parseCli(argv) {
  if (!Array.isArray(argv)) throw Object.assign(new Error('ARGUMENT_INVALID'), { code: 'ARGUMENT_INVALID' });
  const options = { events: false };
  const positionals = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--') {
      positionals.push(...argv.slice(index + 1));
      break;
    }
    const normalized = SHORT_FLAG_ALIASES[token] ?? token;
    if (!normalized.startsWith('--')) {
      positionals.push(token);
      continue;
    }
    const eq = normalized.indexOf('=');
    const name = eq === -1 ? normalized : normalized.slice(0, eq);
    const inline = eq === -1 ? undefined : normalized.slice(eq + 1);
    if (name === '--events') {
      const value = inline ?? argv[index + 1];
      if (inline === undefined) index += 1;
      if (value !== 'stdout') throw Object.assign(new Error('EVENTS_TARGET_INVALID'), { code: 'EVENTS_TARGET_INVALID' });
      options.events = true;
      continue;
    }
    if (BOOLEAN_FLAGS.has(name)) {
      if (inline !== undefined) throw Object.assign(new Error('ARGUMENT_INVALID'), { code: 'ARGUMENT_INVALID' });
      options[camel(name)] = true;
      continue;
    }
    if (!VALUE_FLAGS.has(name)) throw Object.assign(new Error('UNKNOWN_ARGUMENT'), { code: 'UNKNOWN_ARGUMENT' });
    const value = inline ?? argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw Object.assign(new Error('ARGUMENT_INVALID'), { code: 'ARGUMENT_INVALID' });
    if (inline === undefined) index += 1;
    options[camel(name)] = value;
  }
  if (positionals.length > 2) throw Object.assign(new Error('ARGUMENT_INVALID'), { code: 'ARGUMENT_INVALID' });
  if (options.format !== undefined && !['human', 'jsonl'].includes(options.format)) {
    throw Object.assign(new Error('FORMAT_INVALID'), { code: 'FORMAT_INVALID' });
  }
  if (options.executionMode !== undefined && options.executionMode !== 'CONTROLLED') {
    throw Object.assign(new Error('EXECUTION_MODE_INVALID'), { code: 'EXECUTION_MODE_INVALID' });
  }
  if (options.approvalMode !== undefined && !['prompt', 'deny', 'jsonl'].includes(options.approvalMode)) {
    throw Object.assign(new Error('APPROVAL_MODE_INVALID'), { code: 'APPROVAL_MODE_INVALID' });
  }
  if (options.accessMode !== undefined && !['CONTROLLED', 'REQUIRE_APPROVAL', 'FULL_ACCESS'].includes(options.accessMode)) {
    throw Object.assign(new Error('ARGUMENT_INVALID'), { code: 'ARGUMENT_INVALID' });
  }
  if (options.reasoningEffort !== undefined) {
    const normalizedEffort = String(options.reasoningEffort).trim().toLowerCase();
    const mappedEffort = normalizedEffort === 'none' ? 'off' : normalizedEffort;
    if (!['auto', 'off', 'low', 'medium', 'high', 'max'].includes(mappedEffort)) {
      throw Object.assign(new Error('ARGUMENT_INVALID'), { code: 'ARGUMENT_INVALID' });
    }
    options.reasoningEffort = mappedEffort;
  }
  if (options.limit !== undefined && !/^[1-9][0-9]*$/u.test(options.limit)) {
    throw Object.assign(new Error('ARGUMENT_INVALID'), { code: 'ARGUMENT_INVALID' });
  }
  if (options.timeoutMs !== undefined) {
    const timeoutMs = Number(options.timeoutMs);
    if (!/^[1-9][0-9]*$/u.test(options.timeoutMs)
      || !Number.isSafeInteger(timeoutMs)
      || timeoutMs > MAX_TIMEOUT_MS) {
      throw Object.assign(new Error('TIMEOUT_INVALID'), { code: 'TIMEOUT_INVALID' });
    }
  }
  return {
    command: positionals[0],
    subcommand: positionals[1],
    options
  };
}
