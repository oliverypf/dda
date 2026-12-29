import {
  gitPushEvidenceGap,
  hasNegatedGitCommit,
  inspectGitDeliveryShellCommand,
  isGitCommitOrPushRequest,
  isSyncRepoPushAction,
  stripNegatedGitMentions
} from './git-commit-scope.mjs';

const GIT_COMMIT_REQUEST_RE = /(?:\bgit\s+commit\b|\bcommit\s+(?:the\s+|my\s+|all\s+|current\s+|these\s+|staged\s+)?(?:changes|code|files|work)\b|提交(?:并推送)?(?:代码|改动|变更|修改|文件)?)/iu;
const GIT_COMMIT_QUESTION_OR_GUIDE_RE = /(?:[?？]$|(?:如何|怎么|怎样)\s*(?:提交|commit)|\bhow\s+(?:to|do\s+i|can\s+i)\s+commit\b)/iu;

/**
 * Verify that an explicit git commit request did not silently end with only
 * failed `git commit` invocations.
 */
export const gitCommitEvidenceGap = (goal, actions = []) => {
  const instruction = String(goal ?? '').trim();
  if (!instruction) return undefined;
  if (!isGitCommitOrPushRequest(instruction) || hasNegatedGitCommit(instruction)
    || GIT_COMMIT_QUESTION_OR_GUIDE_RE.test(instruction)
    || !GIT_COMMIT_REQUEST_RE.test(stripNegatedGitMentions(instruction))) return undefined;
  let attemptedFailed = false;
  for (const action of Array.isArray(actions) ? actions : []) {
    if (!action || action.invocationAttempted === false) continue;
    if (isSyncRepoPushAction(action) && action.state === 'SUCCEEDED') return undefined;
    if (action.name !== 'shell.execute') continue;
    if (inspectGitDeliveryShellCommand(action.command, action.args) !== 'commit') continue;
    if (action.state === 'SUCCEEDED') return undefined;
    if (action.state === 'FAILED') attemptedFailed = true;
  }
  if (attemptedFailed) {
    return {
      status: 'FAIL',
      reasonCode: 'GIT_COMMIT_FAILED',
      nextAction: 'RETRY_GIT_COMMIT',
      message: 'Requested git commit failed and no subsequent git commit succeeded.'
    };
  }
  return undefined;
};

/**
 * Evaluate structured host-verified delivery contracts for high-value tasks
 * (git commit, git push, etc.) so desktop fast-path verification never marks
 * an unfulfilled or failed delivery as SUCCEEDED.
 */
export const evaluateDeliveryContracts = ({ prompt, actions = [], hasPushCredentials } = {}) => {
  const commitGap = gitCommitEvidenceGap(prompt, actions);
  if (commitGap) return commitGap;
  const pushGap = gitPushEvidenceGap(prompt, actions);
  if (pushGap) {
    const needsCredentials = pushGap.reasonCode === 'GIT_PUSH_AUTH_REQUIRED'
      || (pushGap.reasonCode === 'GIT_PUSH_UNVERIFIED' && hasPushCredentials === false);
    return {
      ...pushGap,
      nextAction: needsCredentials ? 'NEED_PUSH_CREDENTIALS' : 'RETRY_GIT_PUSH'
    };
  }
  return undefined;
};
