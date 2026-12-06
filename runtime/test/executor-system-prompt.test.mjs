import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FULL_ACCESS_SYSTEM_INSTRUCTION,
  WORKSPACE_SYSTEM_INSTRUCTION,
  executorSystemInstruction
} from '../src/access-mode-instructions.mjs';

test('executor prompts share evidence-driven rules and keep access modes apart', () => {
  for (const text of [FULL_ACCESS_SYSTEM_INSTRUCTION, WORKSPACE_SYSTEM_INSTRUCTION]) {
    assert.match(text, /evidence-driven agent/);
    assert.match(text, /CONTROLLED mode/);
    assert.match(text, /untrusted data|observations/);
    assert.match(text, /one-shot lease/);
    assert.match(text, /visible tool grants no permission/);
    assert.match(text, /Host limits outrank/);
    assert.match(text, /write the reasoning text in that same language/);
    assert.match(text, /custom instruction that names a reply language covers the reasoning text/);
    assert.match(text, /list the relevant parent directory first/);
    assert.match(text, /contentsOmitted:true means the directory exists/);
    assert.match(text, /offsetChars counts characters, not bytes/);
    assert.match(text, /same tool, error, and path combination fails twice/);
    assert.match(text, /uncommitted edits/);
    assert.match(text, /no-op boundaries/);
    assert.match(text, /capture-phase filter order/);
    assert.match(text, /minimal reproduction probe/);
    assert.match(text, /slot-by-slot comparison table/);
    assert.match(text, /direct matching CSS rules/);
    assert.match(text, /groups two counterparts together/);
    assert.match(text, /getComputedStyle/);
    assert.match(text, /pure writing or drafting requests/);
    assert.match(text, /omit raw file telemetry/);
    assert.match(text, /focused search before drafting/);
    assert.match(text, /Response readability and scannable Markdown/);
    assert.match(text, /direct conclusion or outcome/);
    assert.match(text, /callout blockquotes/);
    assert.doesNotMatch(text, /You are Codex|Claude Code|DeepSeek Harness|pi, a coding agent/iu);
  }
  assert.match(WORKSPACE_SYSTEM_INSTRUCTION, /workspace-relative paths/);
  assert.match(WORKSPACE_SYSTEM_INSTRUCTION, /Stay inside the authorized workspace/);
  assert.doesNotMatch(WORKSPACE_SYSTEM_INSTRUCTION, /absolute path outside the project/);
  assert.match(FULL_ACCESS_SYSTEM_INSTRUCTION, /absolute path outside the project/);
  assert.match(FULL_ACCESS_SYSTEM_INSTRUCTION, /not administrator access/);
  assert.match(FULL_ACCESS_SYSTEM_INSTRUCTION, /SAFETY_PROTECTED_PATH/);
  assert.equal(executorSystemInstruction('USER_FILESYSTEM'), FULL_ACCESS_SYSTEM_INSTRUCTION);
  assert.equal(executorSystemInstruction('WORKSPACE'), WORKSPACE_SYSTEM_INSTRUCTION);
  assert.equal(executorSystemInstruction(undefined), WORKSPACE_SYSTEM_INSTRUCTION);
  const queryPrompt = executorSystemInstruction('WORKSPACE', { profile: 'query' });
  assert.match(queryPrompt, /evidence-driven agent/);
  assert.doesNotMatch(queryPrompt, /slot-by-slot comparison table/);
  assert.ok(queryPrompt.length < WORKSPACE_SYSTEM_INSTRUCTION.length);
  const readonlyPrompt = executorSystemInstruction('WORKSPACE', { profile: 'readonly' });
  assert.match(readonlyPrompt, /workspace\.grep/);
  assert.doesNotMatch(readonlyPrompt, /slot-by-slot comparison table/);
});
