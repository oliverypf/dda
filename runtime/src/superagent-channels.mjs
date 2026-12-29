// External event-source channel bridges for DDA SuperAgent:
// - WeChat iLink personal bot (channel = 'wechat', threadMode = 'superagent')
// - GitHub Issues & PR comments (channel = 'github', reuses connectors.json + connector-secrets.json)
// Includes anti-loop self-comment marker filtering, mention gate on unsubscribed threads,
// automatic Thread Pass-through on subscribed threads, and Outbox reply delivery.

import { readFile } from 'node:fs/promises';
import {
  defaultConnectorSecretsPath,
  defaultConnectorsConfigPath,
  isForbiddenConnectorHost,
  loadConnectorSecrets,
  loadConnectorsConfig,
  redactConnectorSecrets,
  resolveSecretRef
} from './connector-store.mjs';
import {
  defaultWechatConfigPath,
  defaultWechatSecretsPath,
  defaultWechatStatePath,
  loadWechatConfig
} from './wechat-store.mjs';
import { completeWechatReply, pollWechatOnce } from './wechat-tools.mjs';
import {
  SUPERAGENT_BOT_COMMENT_MARKER,
  defaultSuperagentConfigPath,
  defaultSuperagentDbPath,
  findActiveSubscriptionForThread,
  loadSuperagentConfig,
  readChannelCursor,
  saveChannelCursor
} from './superagent-store.mjs';
import { ingestSuperagentTrigger } from './superagent-engine.mjs';

export const isSuperagentSelfComment = (text) => String(text ?? '').includes(SUPERAGENT_BOT_COMMENT_MARKER);

export function matchesExternalTriggerMention(text, triggerMention = '@dda', hasActiveSubscription = false) {
  if (hasActiveSubscription) return true;
  const cleanMention = String(triggerMention ?? '').trim().toLowerCase();
  if (!cleanMention) return true;
  const cleanText = String(text ?? '').toLowerCase();
  const idx = cleanText.indexOf(cleanMention);
  if (idx < 0) return false;
  const before = idx > 0 ? cleanText.charAt(idx - 1) : ' ';
  const afterIdx = idx + cleanMention.length;
  const after = afterIdx < cleanText.length ? cleanText.charAt(afterIdx) : ' ';
  return !/[a-z0-9_]/iu.test(before) && !/[a-z0-9_]/iu.test(after);
}

const sanitizeSeg = (val, fallback) => {
  const cleaned = String(val ?? '').trim().toLowerCase().replace(/[^a-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 64);
  return cleaned || fallback;
};

export const buildGithubIssueThreadKey = (owner, repo, issueNumber) =>
  `github:${sanitizeSeg(owner, 'owner')}/${sanitizeSeg(repo, 'repo')}:issue-${Math.max(0, Math.floor(Number(issueNumber) || 0))}`;

const resolveGithubConnector = async ({ connectorId, connectorsConfigPath, connectorSecretsPath, env = process.env, allowPrivateHostsForTest = false }) => {
  const store = allowPrivateHostsForTest
    ? await readFile(connectorsConfigPath, 'utf8').then((raw) => JSON.parse(raw)).catch(() => ({ connectors: [] }))
    : await loadConnectorsConfig(connectorsConfigPath);
  const secrets = await loadConnectorSecrets(connectorSecretsPath);
  const list = Array.isArray(store?.connectors) ? store.connectors : [];
  const connector = list.find((item) => item.id === connectorId && item.type === 'github')
    ?? list.find((item) => item.type === 'github' && item.enabled !== false);
  if (!connector) return null;
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'dda-superagent/1.0',
    ...(connector.headers ?? {})
  };
  const secretValues = [];
  const auth = connector.auth ?? { type: 'none' };
  if (auth.type !== 'none') {
    const token = resolveSecretRef(auth.secretRef, { env, secrets });
    if (token) {
      secretValues.push(token);
      if (auth.type === 'bearer') headers.Authorization = `Bearer ${token}`;
      else if (auth.type === 'header' && auth.headerName) headers[auth.headerName] = token;
    }
  }
  return { connector, headers, secretValues };
};

const githubFetchJson = async (urlStr, { method = 'GET', headers = {}, body, secretValues = [], fetchImpl = globalThis.fetch, allowPrivateHostsForTest = false }) => {
  const parsed = new URL(urlStr);
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('GITHUB_URL_INVALID');
  }
  if (!allowPrivateHostsForTest && isForbiddenConnectorHost(parsed.hostname)) {
    throw new Error(`GITHUB_HOST_FORBIDDEN:${parsed.hostname}`);
  }
  const res = await fetchImpl(urlStr, {
    method,
    headers: {
      ...headers,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`GITHUB_HTTP_${res.status}:${redactConnectorSecrets(text.slice(0, 300), secretValues)}`);
  }
  return text ? JSON.parse(text) : null;
};

const extractIssueNumberFromUrl = (issueUrl) => {
  const match = /\/issues\/(\d+)$/u.exec(String(issueUrl ?? ''));
  return match ? Number(match[1]) : 0;
};

export async function ingestWechatInboundToSuperagent(item, {
  dbPath = defaultSuperagentDbPath(),
  configPath = defaultSuperagentConfigPath(),
  config: configOverride,
  wechatConfigPath = defaultWechatConfigPath(),
  wechatSecretsPath = defaultWechatSecretsPath(),
  wechatStatePath = defaultWechatStatePath(),
  routerModelEvaluate,
  offlineRouter = false,
  fetchImpl,
  lookupImpl,
  allowPrivateHostsForTest = false,
  nowMs = Date.now()
} = {}) {
  const config = configOverride ?? await loadSuperagentConfig(configPath);
  const routed = await ingestSuperagentTrigger({
    dbPath,
    configPath,
    config,
    text: item.prompt,
    channel: 'wechat',
    conversationId: item.fromUserId,
    threadKey: item.superagentThreadKey || undefined,
    actorId: item.fromUserId,
    workspacePath: item.unboundProject ? '' : (item.workspacePath || undefined),
    channelMeta: {
      channel: 'wechat',
      wechatToUserId: item.fromUserId,
      wechatContextToken: item.contextToken || '',
      githubConnectorId: '',
      githubOwner: '',
      githubRepo: '',
      githubIssueNumber: 0
    },
    routerModelEvaluate,
    offlineRouter,
    nowMs
  });

  if (config.wechatBridge?.autoReply !== false && item.fromUserId && item.contextToken) {
    const replyText = routed.directReply || '已受理，正在后台隔离 Worker 处理中。';
    await completeWechatReply({
      configPath: wechatConfigPath,
      secretsPath: wechatSecretsPath,
      statePath: wechatStatePath,
      toUserId: item.fromUserId,
      contextToken: item.contextToken,
      text: replyText,
      status: 'SUCCEEDED',
      threadId: routed.thread?.threadKey,
      runId: routed.ticket?.ticketId,
      fetchImpl,
      lookupImpl,
      allowPrivateHostsForTest
    }).catch(() => undefined);
  }

  return routed;
}

export async function pollGithubSuperagentTriggersOnce({
  dbPath = defaultSuperagentDbPath(),
  configPath = defaultSuperagentConfigPath(),
  config: configOverride,
  connectorsConfigPath = defaultConnectorsConfigPath(),
  connectorSecretsPath = defaultConnectorSecretsPath(),
  env = process.env,
  fetchImpl = globalThis.fetch,
  allowPrivateHostsForTest = false,
  routerModelEvaluate,
  offlineRouter = false,
  nowMs = Date.now()
} = {}) {
  const config = configOverride ?? await loadSuperagentConfig(configPath);
  const ghCfg = config.githubBridge;
  if (!ghCfg?.enabled) {
    return { ok: true, skipped: 'GITHUB_BRIDGE_DISABLED', ingested: [], ignored: 0 };
  }

  const resolved = await resolveGithubConnector({
    connectorId: ghCfg.connectorId || 'github',
    connectorsConfigPath,
    connectorSecretsPath,
    env,
    allowPrivateHostsForTest
  });
  if (!resolved) {
    return { ok: false, error: `GITHUB_CONNECTOR_NOT_FOUND:${ghCfg.connectorId || 'github'}`, ingested: [], ignored: 0 };
  }

  const { connector, headers, secretValues } = resolved;
  const baseUrl = String(connector.baseUrl || 'https://api.github.com').replace(/\/+$/u, '');
  const repos = Array.isArray(ghCfg.repos) && ghCfg.repos.length > 0
    ? ghCfg.repos
    : (connector.defaultOwner && connector.defaultRepo ? [`${connector.defaultOwner}/${connector.defaultRepo}`] : []);

  if (repos.length === 0) {
    return { ok: true, skipped: 'GITHUB_REPOS_EMPTY', ingested: [], ignored: 0 };
  }

  const ingested = [];
  let ignored = 0;
  const errors = [];

  for (const slug of repos) {
    const [owner, repo] = String(slug).split('/');
    if (!owner || !repo) continue;
    const cursorKey = `github:${connector.id}:${owner}/${repo}`;
    const cursor = readChannelCursor(dbPath, cursorKey);
    const seenSet = new Set(cursor.seenKeys);
    let newestUpdatedIso = cursor.cursorValue || '';
    const sinceQuery = cursor.cursorValue ? `&since=${encodeURIComponent(cursor.cursorValue)}` : '';

    try {
      if (ghCfg.pollIssues !== false) {
        const issues = await githubFetchJson(
          `${baseUrl}/repos/${owner}/${repo}/issues?state=open&sort=updated&direction=desc&per_page=20${sinceQuery}`,
          { headers, secretValues, fetchImpl, allowPrivateHostsForTest }
        );
        for (const issue of Array.isArray(issues) ? issues : []) {
          const num = Number(issue?.number || 0);
          if (!num) continue;
          const eventKey = `issue:${num}:${issue.updated_at || issue.created_at || ''}`;
          if (seenSet.has(eventKey)) continue;
          const bodyText = `${issue.title ?? ''}\n${issue.body ?? ''}`.trim();
          if (isSuperagentSelfComment(bodyText)) {
            seenSet.add(eventKey);
            continue;
          }
          const threadKey = buildGithubIssueThreadKey(owner, repo, num);
          const activeSub = findActiveSubscriptionForThread(dbPath, threadKey);
          const matched = matchesExternalTriggerMention(bodyText, ghCfg.triggerMention, Boolean(activeSub));
          seenSet.add(eventKey);
          if (issue.updated_at && issue.updated_at > newestUpdatedIso) newestUpdatedIso = issue.updated_at;
          if (!matched) {
            ignored += 1;
            continue;
          }
          const routed = await ingestSuperagentTrigger({
            dbPath,
            configPath,
            config,
            text: bodyText,
            channel: 'github',
            conversationId: `${owner}/${repo}`,
            threadKey,
            actorId: String(issue.user?.login || 'github-user'),
            channelMeta: {
              channel: 'github',
              wechatToUserId: '',
              wechatContextToken: '',
              githubConnectorId: connector.id,
              githubOwner: owner,
              githubRepo: repo,
              githubIssueNumber: num
            },
            routerModelEvaluate,
            offlineRouter,
            nowMs
          });
          ingested.push({ source: 'github-issue', repo: slug, issueNumber: num, route: routed.route, ticketId: routed.ticket?.ticketId ?? '' });
        }
      }

      if (ghCfg.pollComments !== false) {
        const comments = await githubFetchJson(
          `${baseUrl}/repos/${owner}/${repo}/issues/comments?sort=updated&direction=desc&per_page=30${sinceQuery}`,
          { headers, secretValues, fetchImpl, allowPrivateHostsForTest }
        );
        for (const comment of Array.isArray(comments) ? comments : []) {
          const cid = comment?.id;
          const issueNum = extractIssueNumberFromUrl(comment?.issue_url);
          if (!cid || !issueNum) continue;
          const eventKey = `comment:${cid}`;
          if (seenSet.has(eventKey)) continue;
          const bodyText = String(comment?.body ?? '').trim();
          seenSet.add(eventKey);
          if (comment.updated_at && comment.updated_at > newestUpdatedIso) newestUpdatedIso = comment.updated_at;
          if (isSuperagentSelfComment(bodyText)) continue;
          const threadKey = buildGithubIssueThreadKey(owner, repo, issueNum);
          const activeSub = findActiveSubscriptionForThread(dbPath, threadKey);
          const matched = matchesExternalTriggerMention(bodyText, ghCfg.triggerMention, Boolean(activeSub));
          if (!matched) {
            ignored += 1;
            continue;
          }
          const routed = await ingestSuperagentTrigger({
            dbPath,
            configPath,
            config,
            text: bodyText,
            channel: 'github',
            conversationId: `${owner}/${repo}`,
            threadKey,
            actorId: String(comment.user?.login || 'github-user'),
            channelMeta: {
              channel: 'github',
              wechatToUserId: '',
              wechatContextToken: '',
              githubConnectorId: connector.id,
              githubOwner: owner,
              githubRepo: repo,
              githubIssueNumber: issueNum
            },
            routerModelEvaluate,
            offlineRouter,
            nowMs
          });
          ingested.push({ source: 'github-comment', repo: slug, issueNumber: issueNum, commentId: cid, route: routed.route, ticketId: routed.ticket?.ticketId ?? '' });
        }
      }

      saveChannelCursor(dbPath, cursorKey, {
        cursorValue: newestUpdatedIso,
        seenKeys: [...seenSet],
        nowMs
      });
    } catch (error) {
      errors.push({
        repo: slug,
        error: redactConnectorSecrets(error instanceof Error ? error.message : String(error), secretValues)
      });
    }
  }

  return {
    ok: errors.length === 0,
    ingested,
    ignored,
    ...(errors.length > 0 ? { errors } : {})
  };
}

export async function pollSuperagentChannelsOnce({
  dbPath = defaultSuperagentDbPath(),
  configPath = defaultSuperagentConfigPath(),
  config: configOverride,
  wechatConfigPath = defaultWechatConfigPath(),
  wechatSecretsPath = defaultWechatSecretsPath(),
  wechatStatePath = defaultWechatStatePath(),
  connectorsConfigPath = defaultConnectorsConfigPath(),
  connectorSecretsPath = defaultConnectorSecretsPath(),
  env = process.env,
  fetchImpl,
  lookupImpl,
  allowPrivateHostsForTest = false,
  routerModelEvaluate,
  offlineRouter = false,
  nowMs = Date.now()
} = {}) {
  const config = configOverride ?? await loadSuperagentConfig(configPath);
  const wechatResults = [];
  let wechatSkipped = '';

  if (config.wechatBridge?.enabled !== false) {
    try {
      const wechatCfg = await loadWechatConfig(wechatConfigPath, { allowPrivateHostsForTest });
      if (wechatCfg.enabled && wechatCfg.threadMode === 'superagent') {
        const polled = await pollWechatOnce({
          configPath: wechatConfigPath,
          secretsPath: wechatSecretsPath,
          statePath: wechatStatePath,
          env,
          pollerOwner: 'superagent',
          timeoutMs: 6_000,
          fetchImpl,
          lookupImpl,
          allowPrivateHostsForTest
        });
        if (polled.skipped) wechatSkipped = polled.skipped;
        for (const item of polled.inbound ?? []) {
          const routed = await ingestWechatInboundToSuperagent(item, {
            dbPath,
            configPath,
            config,
            wechatConfigPath,
            wechatSecretsPath,
            wechatStatePath,
            routerModelEvaluate,
            offlineRouter,
            fetchImpl,
            lookupImpl,
            allowPrivateHostsForTest,
            nowMs
          });
          wechatResults.push({ route: routed.route, ticketId: routed.ticket?.ticketId ?? '', fromUserId: item.fromUserId });
        }
      } else {
        wechatSkipped = wechatCfg.enabled ? 'NOT_SUPERAGENT_MODE' : 'WECHAT_DISABLED';
      }
    } catch (error) {
      wechatSkipped = error instanceof Error ? error.message : String(error);
    }
  } else {
    wechatSkipped = 'WECHAT_BRIDGE_DISABLED';
  }

  const github = await pollGithubSuperagentTriggersOnce({
    dbPath,
    configPath,
    config,
    connectorsConfigPath,
    connectorSecretsPath,
    env,
    fetchImpl,
    allowPrivateHostsForTest,
    routerModelEvaluate,
    offlineRouter,
    nowMs
  });

  return {
    ok: github.ok !== false,
    wechat: { routed: wechatResults, ...(wechatSkipped ? { skipped: wechatSkipped } : {}) },
    github
  };
}

export async function deliverSuperagentChannelReply(payload = {}, {
  dbPath = defaultSuperagentDbPath(),
  configPath = defaultSuperagentConfigPath(),
  config: configOverride,
  wechatConfigPath = defaultWechatConfigPath(),
  wechatSecretsPath = defaultWechatSecretsPath(),
  wechatStatePath = defaultWechatStatePath(),
  connectorsConfigPath = defaultConnectorsConfigPath(),
  connectorSecretsPath = defaultConnectorSecretsPath(),
  env = process.env,
  fetchImpl = globalThis.fetch,
  lookupImpl,
  allowPrivateHostsForTest = false
} = {}) {
  const config = configOverride ?? await loadSuperagentConfig(configPath);
  const meta = payload?.channelMeta;
  const replyText = String(payload?.replyText ?? '').trim();
  if (!meta || !replyText) return { ok: true, skipped: 'EMPTY_REPLY_OR_META' };

  if (meta.channel === 'bothub') {
    if (!meta.bothubRoomId) return { ok: true, skipped: 'BOTHUB_META_INCOMPLETE' };
    const [
      { appendBothubMessage, defaultBothubDbPath, getBothubBot, setBothubBotStatus },
      { redactBotOutboundText },
      { listOpenSuperagentTickets }
    ] = await Promise.all([
      import('./bothub-store.mjs'),
      import('./bothub-engine.mjs'),
      import('./superagent-store.mjs')
    ]);
    const targetDb = meta.bothubDbPath || defaultBothubDbPath(env);
    const bot = meta.bothubBotId ? getBothubBot(targetDb, meta.bothubBotId) : null;
    if (bot) {
      const targetSuperagentDb = dbPath || defaultSuperagentDbPath(env);
      const openTickets = listOpenSuperagentTickets(targetSuperagentDb, 50);
      const stillBusy = openTickets.some((t) =>
        (t.status === 'OPEN' || t.status === 'RUNNING')
        && t.channelMeta?.channel === 'bothub'
        && t.channelMeta?.bothubBotId === bot.botId
      );
      if (!stillBusy) {
        setBothubBotStatus(targetDb, bot.botId, 'IDLE');
      }
    }
    const safeReply = redactBotOutboundText(replyText, true);
    const msg = appendBothubMessage(targetDb, {
      roomId: meta.bothubRoomId,
      senderKind: bot ? 'BOT' : 'SYSTEM',
      senderId: bot?.botId || 'superagent',
      senderName: bot?.name || meta.bothubBotName || 'SuperAgent 执行回执',
      senderHandle: bot?.handle || meta.bothubBotHandle || 'superagent',
      text: safeReply.text,
      redacted: safeReply.redacted
    });
    return { ok: true, channel: 'bothub', roomId: meta.bothubRoomId, messageId: msg.messageId };
  }

  if (meta.channel === 'wechat') {
    if (config.wechatBridge?.autoReply === false) return { ok: true, skipped: 'WECHAT_AUTO_REPLY_OFF' };
    if (!meta.wechatToUserId || !meta.wechatContextToken) {
      return { ok: true, skipped: 'WECHAT_META_INCOMPLETE' };
    }
    return completeWechatReply({
      configPath: wechatConfigPath,
      secretsPath: wechatSecretsPath,
      statePath: wechatStatePath,
      env,
      toUserId: meta.wechatToUserId,
      contextToken: meta.wechatContextToken,
      text: replyText,
      status: 'SUCCEEDED',
      threadId: payload.threadKey,
      runId: payload.ticketId,
      fetchImpl,
      lookupImpl,
      allowPrivateHostsForTest
    });
  }

  if (meta.channel === 'github') {
    if (config.githubBridge?.autoComment === false) return { ok: true, skipped: 'GITHUB_AUTO_COMMENT_OFF' };
    const resolved = await resolveGithubConnector({
      connectorId: meta.githubConnectorId || config.githubBridge?.connectorId || 'github',
      connectorsConfigPath,
      connectorSecretsPath,
      env,
      allowPrivateHostsForTest
    });
    if (!resolved) return { ok: false, error: 'GITHUB_CONNECTOR_NOT_FOUND' };
    if (resolved.connector.allowWrite === false) return { ok: true, skipped: 'GITHUB_WRITE_DISABLED' };
    if (!meta.githubOwner || !meta.githubRepo || !meta.githubIssueNumber) {
      return { ok: true, skipped: 'GITHUB_META_INCOMPLETE' };
    }
    const baseUrl = String(resolved.connector.baseUrl || 'https://api.github.com').replace(/\/+$/u, '');
    const markedBody = replyText.includes(SUPERAGENT_BOT_COMMENT_MARKER)
      ? replyText
      : `${SUPERAGENT_BOT_COMMENT_MARKER}\n${replyText}`;
    await githubFetchJson(
      `${baseUrl}/repos/${meta.githubOwner}/${meta.githubRepo}/issues/${meta.githubIssueNumber}/comments`,
      {
        method: 'POST',
        headers: resolved.headers,
        body: { body: markedBody },
        secretValues: resolved.secretValues,
        fetchImpl,
        allowPrivateHostsForTest
      }
    );
    return { ok: true, channel: 'github', issueNumber: meta.githubIssueNumber };
  }

  return { ok: true, skipped: 'UNSUPPORTED_CHANNEL' };
}
