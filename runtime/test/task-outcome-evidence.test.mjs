import test from 'node:test';
import assert from 'node:assert/strict';
import { installationEvidenceGap, directResponseSatisfied } from '../src/task-outcome-evidence.mjs';
import { readableNetworkResponse } from '../src/web-lookup.mjs';

test('a blocked installer and a successfully written guide cannot prove installation', () => {
  const goal = '这台机子上需要安装查看pptx的软件，安装一个';
  const install = { name: 'shell.execute', command: 'winget', args: ['install', 'viewer'], state: 'SUCCEEDED' };
  assert.ok(installationEvidenceGap(goal, [{ ...install, state: 'FAILED' }, { name: 'file.write', state: 'SUCCEEDED' }]));
  assert.ok(installationEvidenceGap(goal, [{ ...install, invocationAttempted: false }]));
  assert.equal(installationEvidenceGap(goal, [install]), undefined);
  for (const request of ['请帮我安装 LibreOffice', 'Please install LibreOffice']) {
    assert.ok(installationEvidenceGap(request, []));
    assert.ok(installationEvidenceGap(request, [install]));
    const matching = { ...install, args: ['install', '--id', 'TheDocumentFoundation.LibreOffice'] };
    assert.equal(installationEvidenceGap(request, [matching]), undefined);
    assert.ok(installationEvidenceGap(request, [{ ...matching, args: [...matching.args, '--dry-run'] }]));
    assert.equal(installationEvidenceGap(request, [{ ...matching, args: [...matching.args, '--version', '24.2', '-s', 'winget'] }]), undefined);
  }
  for (const request of ['写一份查看器安装说明', '如何安装 LibreOffice', '不要安装浏览器', '安装失败是什么原因？']) {
    assert.equal(installationEvidenceGap(request, []), undefined);
  }
});

test('raw HTTP challenge and loading shell are not source evidence', () => {
  for (const [status, body] of [[202, 'Processing'], [200, 'Verify you are human'], [200, '<html><body>Loading...</body></html>']]) {
    assert.equal(readableNetworkResponse({ ok: true, status, body }), false);
  }
  assert.equal(readableNetworkResponse({ ok: true, status: 200, body: '{"price":8}' }), true);
});

test('the exact answer must match and must have no actions', () => {
  assert.equal(directResponseSatisfied('reply with ok', 'ok', [], []), true);
  assert.equal(directResponseSatisfied('reply with ok', 'pending', [], []), false);
  assert.equal(directResponseSatisfied('描述这张图片', '已收到图片。', [{}], []), false);
  assert.equal(directResponseSatisfied('描述这张图片', '无法查看图片。', [{}], []), false);
  assert.equal(directResponseSatisfied('描述这张图片', '左上角有一个红色圆形。', [{}], []), true);
  assert.equal(directResponseSatisfied('这张图里有什么设置项？', '设置页提供了默认视觉模型选择框。', [{}], []), true);
  assert.equal(directResponseSatisfied('What settings are shown in this screenshot?', 'The settings page shows a default vision model dropdown.', [{}], []), true);
  assert.equal(directResponseSatisfied('参考这张截图修改 src/main.ts', '已经改好了。', [{}], []), false);
  assert.equal(directResponseSatisfied('根据这张截图帮我修复这个 bug', '已修复。', [{}], []), false);
  assert.equal(directResponseSatisfied('Fix the error shown in this screenshot', 'Fixed.', [{}], []), false);
  assert.equal(directResponseSatisfied('这张图里的代码在仓库哪个文件里？', '在 src/main.ts。', [{}], []), false);
  assert.equal(directResponseSatisfied('reply with ok', 'ok', [], [{ name: 'shell.execute' }]), false);
});

test('declared install requirements override the prompt gate', () => {
  const goal = '这台机子上需要安装查看pptx的软件，安装一个';
  const install = { name: 'shell.execute', command: 'winget', args: ['install', 'viewer'], state: 'SUCCEEDED' };
  assert.equal(installationEvidenceGap(goal, [], { required: false }), undefined);
  assert.equal(installationEvidenceGap('如何安装 LibreOffice', [], { required: false }), undefined);
  assert.ok(installationEvidenceGap(goal, [], { required: true }));
  assert.equal(installationEvidenceGap('把 ripgrep 装上', [{ ...install, args: ['install', 'ripgrep'] }], { required: true }), undefined);
  assert.ok(installationEvidenceGap('把 ripgrep 装上', [], { required: true }));
  assert.ok(installationEvidenceGap(goal, []));
});

test('recognizes shell-wrapped and manual binary installations while rejecting dry runs and checks', () => {
  const goal = '安装browserskill这个流览器访问的工具';
  const copyToBin = {
    name: 'shell.execute',
    command: 'powershell',
    args: ['-NoProfile', '-Command', "$src=Join-Path $env:TEMP 'bsk-x64\\bsk.exe'; $dir=Join-Path $HOME '.local\\bin'; Copy-Item -LiteralPath $src -Destination (Join-Path $dir 'bsk.exe') -Force; & (Join-Path $dir 'bsk.exe') --version"],
    state: 'SUCCEEDED'
  };
  const installSkill = {
    name: 'shell.execute',
    command: 'powershell',
    args: ['-NoProfile', '-Command', '& "$HOME\\.local\\bin\\bsk.exe" install-skill --harness codex --json'],
    state: 'SUCCEEDED'
  };
  const scriptInstall = {
    name: 'shell.execute',
    command: 'powershell',
    args: ['-NoProfile', '-Command', 'irm https://raw.githubusercontent.com/Tencent/BrowserSkill/main/install.ps1 | iex'],
    state: 'SUCCEEDED'
  };
  const versionOnly = {
    name: 'shell.execute',
    command: 'powershell',
    args: ['-NoProfile', '-Command', '& "$HOME\\.local\\bin\\bsk.exe" --version'],
    state: 'SUCCEEDED'
  };
  const whatIfCopy = {
    name: 'shell.execute',
    command: 'powershell',
    args: ['-NoProfile', '-Command', "Copy-Item -LiteralPath $src -Destination \"$HOME\\.local\\bin\\bsk.exe\" -WhatIf"],
    state: 'SUCCEEDED'
  };
  const tempExtractOnly = {
    name: 'shell.execute',
    command: 'powershell',
    args: ['-NoProfile', '-Command', "Expand-Archive -Path \"$env:TEMP\\bsk.zip\" -DestinationPath \"$env:TEMP\\bsk-x64\" -Force"],
    state: 'SUCCEEDED'
  };
  assert.equal(installationEvidenceGap(goal, [copyToBin]), undefined);
  assert.equal(installationEvidenceGap(goal, [installSkill]), undefined);
  assert.equal(installationEvidenceGap(goal, [scriptInstall]), undefined);
  assert.ok(installationEvidenceGap(goal, [versionOnly]));
  assert.ok(installationEvidenceGap(goal, [whatIfCopy]));
  assert.ok(installationEvidenceGap(goal, [tempExtractOnly]));
  assert.equal(installationEvidenceGap('请帮我安装 LibreOffice', [{
    name: 'shell.execute',
    command: 'powershell',
    args: ['-NoProfile', '-Command', 'winget install --id TheDocumentFoundation.LibreOffice'],
    state: 'SUCCEEDED'
  }]), undefined);
  assert.ok(installationEvidenceGap('请帮我安装 LibreOffice', [{
    name: 'shell.execute',
    command: 'powershell',
    args: ['-NoProfile', '-Command', 'winget install --id TheDocumentFoundation.LibreOffice --dry-run'],
    state: 'SUCCEEDED'
  }]));
});
