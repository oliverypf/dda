import test from 'node:test';
import assert from 'node:assert/strict';
import { createPromptSecretRedactor, redactPromptRequest } from '../src/prompt-secret-redactor.mjs';

test('prompt-secret-redactor: deterministically pseudonymizes API keys, bearer tokens, private keys, and connection strings', () => {
  const redactor = createPromptSecretRedactor();
  const sample = [
    'OPENAI_API_KEY=sk-proj-AbCdEfGhIjKlMnOpQrStUvWx1234',
    'Repeat key: sk-proj-AbCdEfGhIjKlMnOpQrStUvWx1234',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig',
    'DATABASE_URL=postgres://admin:SuperSecretPass99@db.internal:5432/app',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAtestkeymaterial\n-----END RSA PRIVATE KEY-----'
  ].join('\n');

  const res = redactor.redactText(sample);
  assert.ok(res.redactionCount >= 5);
  assert.ok(!res.text.includes('sk-proj-AbCdEfGhIjKlMnOpQrStUvWx1234'));
  assert.ok(!res.text.includes('SuperSecretPass99'));
  assert.ok(!res.text.includes('MIIEowIBAAKCAQEAtestkeymaterial'));
  assert.ok(!res.text.includes('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'));

  // Same secret maps to the same pseudonym within a session
  const matches = res.text.match(/<DDA_SECRET_APIKEY_1>/g) ?? [];
  assert.equal(matches.length, 2);

  // Local restore works and clear() wipes the in-memory mapping
  assert.equal(redactor.restoreText(res.text), sample);
  redactor.clear();
  assert.equal(redactor.stats().uniqueSecrets, 0);
  assert.equal(redactor.restoreText('<DDA_SECRET_APIKEY_1>'), '<DDA_SECRET_APIKEY_1>');
});

test('prompt-secret-redactor: does not mangle normal code or template placeholders', () => {
  const redactor = createPromptSecretRedactor();
  const cleanCode = [
    'const api_key = process.env.OPENAI_API_KEY;',
    'const password = "${DB_PASSWORD}";',
    'const token = "<your-token-here>";',
    'function greet(name) { return `Hello ${name}`; }'
  ].join('\n');

  const res = redactor.redactText(cleanCode);
  assert.equal(res.redactionCount, 0);
  assert.equal(res.text, cleanCode);
});

test('prompt-secret-redactor: redacts nested model request messages without mutating input', () => {
  const original = {
    system: 'You are helpful. db_password=MyRealDbPassword123',
    messages: [
      { role: 'user', content: 'Check this token: ghp_1234567890abcdefghij123456' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Found key AKIA1234567890ABCDEF in logs' },
          { type: 'tool-result', output: 'access_token=RealAccessTokenValue987654' }
        ]
      }
    ]
  };

  const { request, redactionCount, categories } = redactPromptRequest(original, { enabled: true });
  assert.equal(redactionCount, 4);
  assert.ok(categories.includes('APIKEY'));
  assert.ok(categories.includes('ENV'));
  assert.ok(!request.system.includes('MyRealDbPassword123'));
  assert.ok(!request.messages[0].content.includes('ghp_1234567890abcdefghij123456'));
  assert.ok(!request.messages[1].content[0].text.includes('AKIA1234567890ABCDEF'));
  assert.ok(!request.messages[1].content[1].output.includes('RealAccessTokenValue987654'));

  // Original input object remains unmutated
  assert.ok(original.system.includes('MyRealDbPassword123'));
  assert.ok(original.messages[0].content.includes('ghp_1234567890abcdefghij123456'));
});

test('prompt-secret-redactor: respects enabled=false opt-out', () => {
  const original = {
    system: 'api_key=sk-proj-AbCdEfGhIjKlMnOpQrStUvWx1234',
    messages: []
  };
  const { request, redactionCount } = redactPromptRequest(original, { enabled: false });
  assert.equal(redactionCount, 0);
  assert.equal(request, original);
});
