// Governed superagent.* agent tools and host `dda superagent` command handler.
// Provides continuous unified Router trigger submission, isolated Worker tick/drain,
// Watchdog sweeps, Ticket adopt/discard/stop lifecycle, and daemon mode.

import { resolve } from 'node:path';
import { CAPABILITIES, SAFETY_ERROR_CODES, SafetyError } from './runtime-safety-monitor.mjs';
import { currentAccessMode } from './filesystem-access.mjs';
import { arg, argValue, currentArgs, hasFlag } from './host/cli-args-and-commands.mjs';
import {
  SuperagentStoreError,
  defaultSuperagentConfigPath,
  defaultSuperagentDbPath,
  getSuperagentTicket,
  listOpenSuperagentTickets,
  loadSuperagentConfig,
  querySuperagentSnapshot,
  saveSuperagentConfig
} from './superagent-store.mjs';
import {
  adoptSuperagentTicket,
  discardSuperagentTicket,
  drainSuperagentEffects,
  flushSuperagentChannelReplies,
  ingestSuperagentTrigger,
  runClaimedSuperagentWorker,
  runSuperagentWatchdog,
  stopSuperagentTicket
} from './superagent-engine.mjs';
import { pollSuperagentChannelsOnce } from './superagent-channels.mjs';

const DEFAULT_DAEMON_INTERVAL_MS = 10_000;
const MIN_DAEMON_INTERVAL_MS = 2_000;
const MAX_DAEMON_INTERVAL_MS = 300_000;

const parseJsonArg = (raw, fieldName) => {
  if (raw === undefined || raw === null || raw === '') return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    throw new SuperagentStoreError('SUPERAGENT_ARG_INVALID', `${fieldName} must be valid JSON`);
  }
};

const parseListArg = (raw) => {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const trimmed = String(raw).trim();
  if (trimmed.startsWith('[')) {
    const parsed = parseJsonArg(trimmed, 'list');
    if (Array.isArray(parsed)) return parsed.map((item) => String(item ?? '').trim()).filter(Boolean);
  }
  return trimmed.split(',').map((item) => item.trim()).filter(Boolean);
};

const parseIntervalMs = (raw) => {
  if (raw === undefined || raw === '') return DEFAULT_DAEMON_INTERVAL_MS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < MIN_DAEMON_INTERVAL_MS || n > MAX_DAEMON_INTERVAL_MS) {
    throw new SuperagentStoreError('SUPERAGENT_ARG_INVALID', `--interval-ms must be between ${MIN_DAEMON_INTERVAL_MS} and ${MAX_DAEMON_INTERVAL_MS}`);
  }
  return Math.floor(n);
};

const resolveOperation = () => {
  const explicit = argValue('--operation');
  if (explicit) return explicit.trim().toLowerCase();
  const positional = currentArgs().find((token) => !token.startsWith('--'));
  return String(positional || 'status').trim().toLowerCase();
};

const toCompactTicket = (ticket) => ({
  ticketId: ticket.ticketId,
  threadKey: ticket.threadKey,
  title: ticket.title,
  status: ticket.status,
  routerNote: ticket.routerNote,
  mandateDigest: ticket.mandateDigest,
  allowedPaths: ticket.mandate?.allowedPaths ?? [],
  allowedCapabilities: ticket.mandate?.allowedCapabilities ?? [],
  isolationMode: ticket.mandate?.isolationMode ?? 'workspace_sandbox',
  workspacePath: ticket.mandate?.workspacePath ?? '',
  ...(ticket.worktree ? { worktreeBranch: ticket.worktree.branch, changedFiles: ticket.worktree.changedFiles } : {}),
  watchdogStrikes: ticket.watchdogStrikes,
  ...(ticket.lastError ? { lastError: ticket.lastError } : {}),
  updatedAtMs: ticket.updatedAtMs
});

export function registerSuperagentTools(registry, {
  dbPath = defaultSuperagentDbPath(),
  configPath = defaultSuperagentConfigPath(),
  getWorkspaceRoot = () => '',
  getAccessMode = () => currentAccessMode(),
  leaseProvider,
  onApprovalRequested,
  onApprovalResolved
} = {}) {
  const runWriteWithLease = async (capability, payload, fn) => {
    const mode = typeof getAccessMode === 'function' ? getAccessMode() : 'REQUIRE_APPROVAL';
    if (mode !== 'FULL_ACCESS') {
      if (!leaseProvider || typeof leaseProvider.issue !== 'function') {
        throw new SafetyError(SAFETY_ERROR_CODES.LEASE_REQUIRED, `SuperAgent action requires ${capability} approval lease`);
      }
      const lease = await leaseProvider.issue({
        capability,
        action: payload.action || 'superagent.mutate',
        target: payload.ticketId || payload.threadKey || 'superagent',
        reason: payload.reason || 'SuperAgent control action',
        onApprovalRequested,
        onApprovalResolved
      });
      if (!lease) {
        throw new SafetyError(SAFETY_ERROR_CODES.LEASE_REQUIRED, `Approval denied for ${capability}`);
      }
    }
    return fn();
  };

  registry.register({
    name: 'superagent.status',
    description: 'Inspect the local SuperAgent Router/Worker/Subscription/Watchdog summary.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        enabled: { type: 'boolean' },
        maxConcurrentWorkers: { type: 'integer' },
        counts: { type: 'object', additionalProperties: false, properties: {
          openTickets: { type: 'integer' },
          runningTickets: { type: 'integer' },
          readyForReviewTickets: { type: 'integer' },
          blockedTickets: { type: 'integer' },
          completedTickets: { type: 'integer' },
          stoppedTickets: { type: 'integer' },
          failedTickets: { type: 'integer' },
          activeSubscriptions: { type: 'integer' },
          pendingEffects: { type: 'integer' },
          runningWorkers: { type: 'integer' },
          watchdogEvents: { type: 'integer' }
        } },
        activeTickets: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              ticketId: { type: 'string' },
              threadKey: { type: 'string' },
              title: { type: 'string' },
              status: { type: 'string' },
              routerNote: { type: 'string' },
              mandateDigest: { type: 'string' },
              allowedPaths: { type: 'array', items: { type: 'string' } },
              allowedCapabilities: { type: 'array', items: { type: 'string' } },
              isolationMode: { type: 'string' },
              workspacePath: { type: 'string' },
              worktreeBranch: { type: 'string' },
              changedFiles: { type: 'array', items: { type: 'string' } },
              watchdogStrikes: { type: 'integer' },
              lastError: { type: 'string' },
              updatedAtMs: { type: 'integer' }
            },
            additionalProperties: false
          }
        }
      },
      required: ['ok'],
      additionalProperties: false
    },
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: async () => {
      const config = await loadSuperagentConfig(configPath);
      const snap = querySuperagentSnapshot(dbPath, { limit: 20 });
      return {
        ok: true,
        enabled: config.enabled,
        maxConcurrentWorkers: config.maxConcurrentWorkers,
        counts: snap.counts,
        activeTickets: snap.tickets.slice(0, 10).map(toCompactTicket)
      };
    }
  });

  registry.register({
    name: 'superagent.list_tickets',
    description: 'List SuperAgent tickets with optional status filter.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['OPEN', 'RUNNING', 'READY_FOR_REVIEW', 'BLOCKED', 'COMPLETED', 'STOPPED', 'FAILED'] },
        limit: { type: 'integer', minimum: 1, maximum: 50 }
      },
      additionalProperties: false
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        tickets: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              ticketId: { type: 'string' },
              threadKey: { type: 'string' },
              title: { type: 'string' },
              status: { type: 'string' },
              routerNote: { type: 'string' },
              mandateDigest: { type: 'string' },
              allowedPaths: { type: 'array', items: { type: 'string' } },
              allowedCapabilities: { type: 'array', items: { type: 'string' } },
              isolationMode: { type: 'string' },
              workspacePath: { type: 'string' },
              worktreeBranch: { type: 'string' },
              changedFiles: { type: 'array', items: { type: 'string' } },
              watchdogStrikes: { type: 'integer' },
              lastError: { type: 'string' },
              updatedAtMs: { type: 'integer' }
            },
            additionalProperties: false
          }
        }
      },
      required: ['ok', 'tickets'],
      additionalProperties: false
    },
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: async ({ status, limit = 20 }) => {
      const snap = querySuperagentSnapshot(dbPath, { ticketStatus: status, limit });
      return { ok: true, tickets: snap.tickets.map(toCompactTicket) };
    }
  });

  registry.register({
    name: 'superagent.get_ticket',
    description: 'Get full detail of one SuperAgent ticket including its immutable Mandate and worktree summary.',
    inputSchema: {
      type: 'object',
      properties: {
        ticketId: { type: 'string', minLength: 3, maxLength: 64 }
      },
      required: ['ticketId'],
      additionalProperties: false
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        error: { type: 'string' },
        ticket: {
          type: 'object',
          properties: {
            ticketId: { type: 'string' },
            threadKey: { type: 'string' },
            title: { type: 'string' },
            status: { type: 'string' },
            routerNote: { type: 'string' },
            mandateDigest: { type: 'string' },
            allowedPaths: { type: 'array', items: { type: 'string' } },
            allowedCapabilities: { type: 'array', items: { type: 'string' } },
            isolationMode: { type: 'string' },
            workspacePath: { type: 'string' },
            worktreeBranch: { type: 'string' },
            changedFiles: { type: 'array', items: { type: 'string' } },
            watchdogStrikes: { type: 'integer' },
            lastError: { type: 'string' },
            updatedAtMs: { type: 'integer' }
          },
          additionalProperties: false
        }
      },
      required: ['ok'],
      additionalProperties: false
    },
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: async ({ ticketId }) => {
      const ticket = getSuperagentTicket(dbPath, ticketId);
      if (!ticket) return { ok: false, error: `TICKET_NOT_FOUND:${ticketId}` };
      return { ok: true, ticket: toCompactTicket(ticket) };
    }
  });

  registry.register({
    name: 'superagent.submit_trigger',
    description: 'Submit a message/task trigger to the unified SuperAgent Router. Subscribed threads pass straight through to their Worker; new threads create a scoped Mandate ticket.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: 8000 },
        threadKey: { type: 'string', maxLength: 200 },
        allowedPaths: { type: 'array', items: { type: 'string', maxLength: 240 }, maxItems: 16 }
      },
      required: ['text'],
      additionalProperties: false
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        route: { type: 'string' },
        routerCalled: { type: 'boolean' },
        directReply: { type: 'string' },
        ticketId: { type: 'string' },
        threadKey: { type: 'string' },
        error: { type: 'string' }
      },
      required: ['ok'],
      additionalProperties: false
    },
    readOnly: false,
    metadata: { actionClass: 'EFFECT', capability: CAPABILITIES.WRITE_FILE },
    handler: async ({ text, threadKey, allowedPaths }) => runWriteWithLease(
      CAPABILITIES.WRITE_FILE,
      { action: 'superagent.submit_trigger', threadKey, reason: 'Submit trigger to SuperAgent Router' },
      async () => {
        const res = await ingestSuperagentTrigger({
          dbPath,
          configPath,
          text,
          threadKey,
          workspacePath: getWorkspaceRoot() || undefined,
          allowedPaths
        });
        return {
          ok: Boolean(res.ok),
          route: String(res.route ?? ''),
          routerCalled: Boolean(res.routerCalled),
          directReply: String(res.directReply ?? ''),
          ...(res.ticket?.ticketId ? { ticketId: res.ticket.ticketId } : {}),
          ...(res.thread?.threadKey ? { threadKey: res.thread.threadKey } : {})
        };
      }
    )
  });

  registry.register({
    name: 'superagent.stop_ticket',
    description: 'Stop the active Worker of a SuperAgent ticket.',
    inputSchema: {
      type: 'object',
      properties: {
        ticketId: { type: 'string', minLength: 3, maxLength: 64 },
        reason: { type: 'string', maxLength: 240 }
      },
      required: ['ticketId'],
      additionalProperties: false
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        ticketId: { type: 'string' },
        terminatedAssignments: { type: 'integer' },
        error: { type: 'string' }
      },
      required: ['ok'],
      additionalProperties: false
    },
    readOnly: false,
    metadata: { actionClass: 'EFFECT', capability: CAPABILITIES.WRITE_FILE },
    handler: async ({ ticketId, reason }) => runWriteWithLease(
      CAPABILITIES.WRITE_FILE,
      { action: 'superagent.stop_ticket', ticketId, reason: reason || 'Stop SuperAgent ticket' },
      async () => {
        const res = await stopSuperagentTicket({ dbPath, ticketId, reason });
        return {
          ok: Boolean(res.ok),
          ticketId,
          ...(Number.isInteger(res.terminatedAssignments) ? { terminatedAssignments: res.terminatedAssignments } : {}),
          ...(res.error ? { error: String(res.error) } : {})
        };
      }
    )
  });

  registry.register({
    name: 'superagent.adopt_ticket',
    description: 'Verify Mandate scope and adopt a completed SuperAgent ticket worktree diff into the primary workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        ticketId: { type: 'string', minLength: 3, maxLength: 64 },
        dryRun: { type: 'boolean' }
      },
      required: ['ticketId'],
      additionalProperties: false
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        ticketId: { type: 'string' },
        dryRun: { type: 'boolean' },
        applied: { type: 'boolean' },
        mergedFiles: { type: 'array', items: { type: 'string' } },
        error: { type: 'string' }
      },
      required: ['ok'],
      additionalProperties: false
    },
    readOnly: false,
    metadata: { actionClass: 'EFFECT', capability: CAPABILITIES.WRITE_FILE },
    handler: async ({ ticketId, dryRun = false }) => runWriteWithLease(
      CAPABILITIES.WRITE_FILE,
      { action: 'superagent.adopt_ticket', ticketId, reason: 'Adopt SuperAgent ticket changes' },
      async () => {
        const res = await adoptSuperagentTicket({ dbPath, ticketId, dryRun });
        return {
          ok: Boolean(res.ok),
          ticketId,
          dryRun: Boolean(dryRun),
          ...(res.merge ? { applied: Boolean(res.merge.applied), mergedFiles: Array.isArray(res.merge.mergedFiles) ? res.merge.mergedFiles : [] } : {}),
          ...(res.error ? { error: String(res.error) } : {})
        };
      }
    )
  });

  registry.register({
    name: 'superagent.discard_ticket',
    description: 'Discard a SuperAgent ticket isolated worktree branch and close the ticket.',
    inputSchema: {
      type: 'object',
      properties: {
        ticketId: { type: 'string', minLength: 3, maxLength: 64 }
      },
      required: ['ticketId'],
      additionalProperties: false
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        ticketId: { type: 'string' },
        worktreeRemoved: { type: 'boolean' },
        error: { type: 'string' }
      },
      required: ['ok'],
      additionalProperties: false
    },
    readOnly: false,
    metadata: { actionClass: 'EFFECT', capability: CAPABILITIES.WRITE_FILE },
    handler: async ({ ticketId }) => runWriteWithLease(
      CAPABILITIES.WRITE_FILE,
      { action: 'superagent.discard_ticket', ticketId, reason: 'Discard SuperAgent ticket changes' },
      async () => {
        const res = await discardSuperagentTicket({ dbPath, ticketId });
        return {
          ok: Boolean(res.ok),
          ticketId,
          ...(typeof res.worktreeRemoved === 'boolean' ? { worktreeRemoved: res.worktreeRemoved } : {}),
          ...(res.error ? { error: String(res.error) } : {})
        };
      }
    )
  });

  registry.register({
    name: 'superagent.poll_channels',
    description: 'Poll enabled external event channels (WeChat iLink in superagent mode and GitHub Issues/PR comments) into the SuperAgent Router.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        wechatRouted: { type: 'integer' },
        githubIngested: { type: 'integer' },
        githubIgnored: { type: 'integer' },
        error: { type: 'string' }
      },
      required: ['ok'],
      additionalProperties: false
    },
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: async () => {
      const res = await pollSuperagentChannelsOnce({ dbPath, configPath });
      return {
        ok: Boolean(res.ok),
        wechatRouted: Array.isArray(res.wechat?.routed) ? res.wechat.routed.length : 0,
        githubIngested: Array.isArray(res.github?.ingested) ? res.github.ingested.length : 0,
        githubIgnored: Number(res.github?.ignored ?? 0),
        ...(res.github?.error ? { error: String(res.github.error) } : {})
      };
    }
  });
}

function buildConfigPatchFromFlags() {
  const patch = {};
  const jsonRaw = argValue('--config-json');
  if (jsonRaw) {
    const parsed = parseJsonArg(jsonRaw, '--config-json');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new SuperagentStoreError('SUPERAGENT_CONFIG_INVALID', '--config-json must be a JSON object');
    }
    Object.assign(patch, parsed);
  }
  const enabledRaw = argValue('--enabled');
  if (enabledRaw !== undefined) {
    const low = String(enabledRaw).trim().toLowerCase();
    patch.enabled = ['true', '1', 'yes', 'on'].includes(low);
  }
  const routerModel = argValue('--router-model');
  if (routerModel !== undefined) patch.routerModel = routerModel;
  const workerModel = argValue('--worker-model');
  if (workerModel !== undefined) patch.workerModel = workerModel;
  const maxWorkers = argValue('--max-workers');
  if (maxWorkers !== undefined) patch.maxConcurrentWorkers = Number(maxWorkers);
  const workspace = argValue('--workspace');
  if (workspace !== undefined) patch.defaultWorkspacePath = workspace ? resolve(workspace) : '';
  const isolationMode = argValue('--isolation-mode');
  if (isolationMode !== undefined) patch.isolationMode = isolationMode;
  const allowedPaths = parseListArg(argValue('--allowed-paths'));
  if (allowedPaths !== undefined) patch.allowedPaths = allowedPaths;
  const allowedCapabilities = parseListArg(argValue('--allowed-capabilities'));
  if (allowedCapabilities !== undefined) patch.allowedCapabilities = allowedCapabilities;
  const allowedCommands = parseListArg(argValue('--allowed-commands'));
  if (allowedCommands !== undefined) patch.allowedCommands = allowedCommands;
  const allowedActors = parseListArg(argValue('--allowed-users'));
  if (allowedActors !== undefined) patch.allowedActors = allowedActors;
  const hbTimeout = argValue('--heartbeat-timeout-ms');
  if (hbTimeout !== undefined) patch.heartbeatTimeoutMs = Number(hbTimeout);
  const maxDuration = argValue('--max-duration-ms');
  if (maxDuration !== undefined) patch.maxWorkerDurationMs = Number(maxDuration);
  const wechatBridgeRaw = argValue('--wechat-bridge');
  if (wechatBridgeRaw !== undefined) {
    const low = String(wechatBridgeRaw).trim().toLowerCase();
    patch.wechatBridge = { ...(patch.wechatBridge ?? {}), enabled: ['true', '1', 'yes', 'on'].includes(low) };
  }
  const ghBridgeRaw = argValue('--github-bridge');
  if (ghBridgeRaw !== undefined) {
    const low = String(ghBridgeRaw).trim().toLowerCase();
    patch.githubBridge = { ...(patch.githubBridge ?? {}), enabled: ['true', '1', 'yes', 'on'].includes(low) };
  }
  const ghConnId = argValue('--github-connector-id');
  if (ghConnId !== undefined) patch.githubBridge = { ...(patch.githubBridge ?? {}), connectorId: ghConnId };
  const ghRepos = parseListArg(argValue('--github-repos'));
  if (ghRepos !== undefined) patch.githubBridge = { ...(patch.githubBridge ?? {}), repos: ghRepos };
  const ghMention = argValue('--github-mention');
  if (ghMention !== undefined) patch.githubBridge = { ...(patch.githubBridge ?? {}), triggerMention: ghMention };
  const ghAutoComment = argValue('--github-auto-comment');
  if (ghAutoComment !== undefined) {
    const low = String(ghAutoComment).trim().toLowerCase();
    patch.githubBridge = { ...(patch.githubBridge ?? {}), autoComment: ['true', '1', 'yes', 'on'].includes(low) };
  }
  return patch;
}

export async function runSuperagentCommand() {
  const operation = resolveOperation();
  const dbPath = arg('--superagent-db', '') || defaultSuperagentDbPath();
  const configPath = arg('--superagent-config', '') || defaultSuperagentConfigPath();

  try {
    if (operation === 'status') {
      const config = await loadSuperagentConfig(configPath);
      const snapshot = querySuperagentSnapshot(dbPath, {
        ticketStatus: argValue('--status'),
        threadKey: argValue('--thread-key'),
        limit: Number(argValue('--limit') || 50)
      });
      return { ok: true, dbPath, configPath, config, ...snapshot };
    }

    if (operation === 'config') {
      const config = await loadSuperagentConfig(configPath);
      return { ok: true, configPath, config };
    }

    if (operation === 'update-config') {
      const patch = buildConfigPatchFromFlags();
      const config = await saveSuperagentConfig(configPath, patch);
      return { ok: true, configPath, config };
    }

    if (operation === 'submit' || operation === 'ingest') {
      const text = argValue('--text') ?? argValue('--prompt') ?? '';
      const result = await ingestSuperagentTrigger({
        dbPath,
        configPath,
        text,
        channel: arg('--channel', 'local'),
        conversationId: arg('--conversation-id', 'default'),
        threadKey: argValue('--thread-key'),
        actorId: arg('--actor', 'local-user'),
        workspacePath: argValue('--workspace'),
        allowedPaths: parseListArg(argValue('--allowed-paths')),
        allowedCapabilities: parseListArg(argValue('--allowed-capabilities')),
        allowedCommands: parseListArg(argValue('--allowed-commands')),
        maxDurationMs: argValue('--max-duration-ms') ? Number(argValue('--max-duration-ms')) : undefined,
        offlineRouter: hasFlag('--offline-router')
      });
      let drainResult;
      if (hasFlag('--spawn-now') && result.effects?.length > 0) {
        drainResult = await drainSuperagentEffects({ dbPath, configPath });
      }
      const snapshot = querySuperagentSnapshot(dbPath, { limit: 50 });
      return { ok: true, dbPath, configPath, ...result, ...(drainResult ? { drainResult } : {}), snapshot };
    }

    if (operation === 'tickets') {
      const snapshot = querySuperagentSnapshot(dbPath, {
        ticketStatus: argValue('--status'),
        threadKey: argValue('--thread-key'),
        limit: Number(argValue('--limit') || 50)
      });
      return { ok: true, dbPath, counts: snapshot.counts, tickets: snapshot.tickets };
    }

    if (operation === 'ticket-get' || operation === 'ticket') {
      const ticketId = argValue('--ticket-id');
      if (!ticketId) return { ok: false, error: 'TICKET_ID_REQUIRED' };
      const ticket = getSuperagentTicket(dbPath, ticketId);
      if (!ticket) return { ok: false, error: `TICKET_NOT_FOUND:${ticketId}` };
      return { ok: true, dbPath, ticket };
    }

    if (operation === 'threads') {
      const snapshot = querySuperagentSnapshot(dbPath, { limit: Number(argValue('--limit') || 50) });
      return { ok: true, dbPath, threads: snapshot.threads, subscriptions: snapshot.subscriptions };
    }

    if (operation === 'decisions') {
      const snapshot = querySuperagentSnapshot(dbPath, { limit: Number(argValue('--limit') || 50) });
      return { ok: true, dbPath, decisions: snapshot.recentDecisions };
    }

    if (operation === 'effects') {
      const snapshot = querySuperagentSnapshot(dbPath, { limit: Number(argValue('--limit') || 50) });
      return { ok: true, dbPath, effects: snapshot.pendingEffects };
    }

    if (operation === 'adopt') {
      const ticketId = argValue('--ticket-id');
      if (!ticketId) return { ok: false, error: 'TICKET_ID_REQUIRED' };
      return adoptSuperagentTicket({ dbPath, ticketId, dryRun: hasFlag('--dry-run') });
    }

    if (operation === 'discard') {
      const ticketId = argValue('--ticket-id');
      if (!ticketId) return { ok: false, error: 'TICKET_ID_REQUIRED' };
      return discardSuperagentTicket({ dbPath, ticketId });
    }

    if (operation === 'stop') {
      const ticketId = argValue('--ticket-id');
      if (!ticketId) return { ok: false, error: 'TICKET_ID_REQUIRED' };
      return stopSuperagentTicket({ dbPath, ticketId, reason: arg('--reason', 'CLI 手动停止') });
    }

    if (operation === 'watchdog') {
      const sweep = await runSuperagentWatchdog({ dbPath, configPath });
      const snapshot = querySuperagentSnapshot(dbPath, { limit: 50 });
      return { ok: true, dbPath, ...sweep, recentWatchdogEvents: snapshot.recentWatchdogEvents };
    }

    if (operation === 'poll-channels') {
      const channels = await pollSuperagentChannelsOnce({ dbPath, configPath });
      const snapshot = querySuperagentSnapshot(dbPath, { limit: 50 });
      return { ok: channels.ok !== false, dbPath, channels, ...snapshot };
    }

    if (operation === 'tick') {
      let channels;
      try {
        channels = await pollSuperagentChannelsOnce({ dbPath, configPath });
      } catch (err) {
        channels = { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
      const watchdog = await runSuperagentWatchdog({ dbPath, configPath });
      const drain = await drainSuperagentEffects({ dbPath, configPath, detachWorkers: true });
      const config = await loadSuperagentConfig(configPath);
      const snapshot = querySuperagentSnapshot(dbPath, { limit: 50 });
      return { ok: true, dbPath, configPath, config, channels, watchdog, drain, ...snapshot };
    }

    if (operation === 'run-worker') {
      const ticketId = argValue('--ticket-id');
      if (!ticketId) return { ok: false, error: 'TICKET_ID_REQUIRED' };
      const assignmentId = argValue('--assignment-id') || '';
      const effectSeqs = parseListArg(argValue('--effect-seqs'))
        .map((item) => Number(item))
        .filter((num) => Number.isInteger(num) && num > 0);
      const outcome = await runClaimedSuperagentWorker({
        dbPath,
        ticketId,
        assignmentId,
        effectSeqs,
        dedicatedProcess: true
      });
      await flushSuperagentChannelReplies({ dbPath, configPath }).catch(() => undefined);
      return { ok: true, dbPath, outcome };
    }

    if (operation === 'daemon') {
      const intervalMs = parseIntervalMs(argValue('--interval-ms'));
      let stopping = false;
      const stop = () => { stopping = true; };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      process.stdout.write(`${JSON.stringify({ type: 'superagent_daemon', event: 'ready', intervalMs, dbPath, atMs: Date.now() })}\n`);
      let cycles = 0;
      while (!stopping) {
        cycles += 1;
        try {
          const channels = await pollSuperagentChannelsOnce({ dbPath, configPath }).catch((err) => ({ ok: false, error: err instanceof Error ? err.message : String(err) }));
          const watchdog = await runSuperagentWatchdog({ dbPath, configPath });
          const drain = await drainSuperagentEffects({ dbPath, configPath });
          process.stdout.write(`${JSON.stringify({
            type: 'superagent_daemon',
            event: 'tick',
            cycle: cycles,
            wechatRouted: Array.isArray(channels?.wechat?.routed) ? channels.wechat.routed.length : 0,
            githubIngested: Array.isArray(channels?.github?.ingested) ? channels.github.ingested.length : 0,
            checked: watchdog.checked,
            interventions: watchdog.interventions.length,
            claimedEffects: drain.claimed,
            atMs: Date.now()
          })}\n`);
        } catch (error) {
          process.stdout.write(`${JSON.stringify({
            type: 'superagent_daemon',
            event: 'error',
            error: error instanceof Error ? error.message : String(error),
            atMs: Date.now()
          })}\n`);
        }
        if (stopping) break;
        await new Promise((resolveSleep) => {
          const timer = setTimeout(resolveSleep, intervalMs);
          timer.unref?.();
        });
      }
      return { ok: true, dbPath, state: 'STOPPED', cycles };
    }

    if (operation === 'open-tickets') {
      return { ok: true, dbPath, tickets: listOpenSuperagentTickets(dbPath, Number(argValue('--limit') || 20)) };
    }

    return { ok: false, error: `SUPERAGENT_OPERATION_INVALID:${operation}` };
  } catch (error) {
    if (error instanceof SuperagentStoreError) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}
