import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'rookiedsh-batchb-'));
const bundlePath = path.join(tempDirectory, 'batchb.cjs');

try {
  await esbuild.build({
    stdin: {
      contents: `
        export * from './src/main/runtime/RuntimeOutputChannel.ts';
        export * from './src/main/runtime/RuntimeOperationCoordinator.ts';
        export * from './src/main/security/externalTextRedaction.ts';
        export * from './src/main/runtime/dsh/DshApiClient.ts';
      `,
      resolveDir: root,
      sourcefile: 'runtime-batchb-entry.ts',
    },
    outfile: bundlePath,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
  });
  const api = await import(pathToFileURL(bundlePath).href);

  let batches = 0;
  let outputEntries = 0;
  const output = new api.RuntimeOutputChannel(5);
  output.subscribe((batch) => {
    batches += 1;
    outputEntries += batch.entries.length;
  });
  for (let index = 0; index < 200; index += 1) {
    output.push({ timestamp: new Date().toISOString(), stream: 'stdout', message: `line-${index}` });
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(batches, 1, 'sustained output must be batched into one output notification');
  assert.equal(outputEntries, 200);

  const coordinator = new api.RuntimeOperationCoordinator();
  let starts = 0;
  let releaseStart;
  const startGate = new Promise((resolve) => { releaseStart = resolve; });
  const firstStart = coordinator.run('START', async () => {
    starts += 1;
    await startGate;
  });
  const duplicateStart = coordinator.run('START', async () => { starts += 100; });
  assert.strictEqual(firstStart, duplicateStart, 'duplicate starts must coalesce');
  await Promise.resolve();
  assert.equal(starts, 1);
  await assert.rejects(
    coordinator.run('RESTART', async () => undefined),
    (error) => error?.conflict?.code === 'RUNTIME_BUSY' && error.conflict.active === 'START',
  );
  releaseStart();
  await firstStart;

  let releaseUpdate;
  const updateGate = new Promise((resolve) => { releaseUpdate = resolve; });
  const update = coordinator.run('UPDATE', async () => updateGate);
  await Promise.resolve();
  await assert.rejects(
    coordinator.run('RESTART', async () => undefined),
    (error) => error?.conflict?.code === 'RUNTIME_BUSY' && error.conflict.active === 'UPDATE',
  );
  releaseUpdate();
  await update;
  await assert.rejects(
    coordinator.run('UPDATE', async () => { throw new Error('update failed'); }),
    /update failed/,
  );
  await coordinator.run('START', async () => undefined);
  const quit = coordinator.requestQuit(async () => undefined);
  await assert.rejects(coordinator.run('STOP', async () => undefined), (error) => error?.conflict?.code === 'APP_QUIT_IN_PROGRESS');
  await quit;

  const secretText = 'Authorization: Bearer super-secret apiKey=key-123 access_token=token-456 password: pass-789 https://user:pwd@example.test/api?secret=query-secret';
  const redacted = api.redactExternalText(secretText);
  for (const secret of ['super-secret', 'key-123', 'token-456', 'pass-789', 'pwd', 'query-secret']) {
    assert.equal(redacted.includes(secret), false, `redaction must remove ${secret}`);
  }
  assert.match(redacted, /\[REDACTED\]/);
  const redactedObject = api.redactExternalValue({ headers: { authorization: 'Bearer object-secret' }, message: 'token: object-token' });
  assert.equal(JSON.stringify(redactedObject).includes('object-secret'), false);
  assert.equal(JSON.stringify(redactedObject).includes('object-token'), false);

  assert.equal(new api.DshApiError('connection refused', null, 'CONNECTION_REFUSED').kind, 'CONNECTION_REFUSED');
  assert.equal(new api.DshApiError('timeout', null, 'TIMEOUT').kind, 'TIMEOUT');
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    const error = new TypeError('fetch failed');
    error.cause = { code: 'ECONNREFUSED' };
    throw error;
  };
  await assert.rejects(
    new api.DshApiClient('http://localhost:3080', 25).call('llm.providers', {}),
    (error) => error?.kind === 'CONNECTION_REFUSED' && error?.code === 'ECONNREFUSED',
  );
  globalThis.fetch = previousFetch;

  const unsupported = {
    runtimeId: 'deepseek-harness',
    adapterKind: 'deepseek-harness',
    dshVersion: '0.1.1-rc.2',
    checkedAt: new Date().toISOString(),
    createSession: 'UNKNOWN',
    submitInput: 'UNKNOWN',
    queryState: 'UNKNOWN',
    subscribeEvents: 'UNKNOWN',
    cancel: 'UNKNOWN',
    resume: 'UNKNOWN',
    permissionInput: 'UNKNOWN',
    source: 'installed-package-audit',
    compatibilityWarning: 'No stable external execution API confirmed.',
  };
  assert.equal(unsupported.createSession, 'UNKNOWN');

  console.log('Runtime Batch B smoke test passed.');
} finally {
  await fs.rm(tempDirectory, { recursive: true, force: true });
}
