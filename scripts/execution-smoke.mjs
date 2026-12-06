import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'rookiedsh-execution-'));
process.env.ROOKIE_DSH_DATA_DIR = path.join(tempDirectory, 'data');
const bundlePath = path.join(tempDirectory, 'execution.cjs');

const electronMock = {
  name: 'electron-mock',
  setup(build) {
    build.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'rookiedsh-test' }));
    build.onLoad({ filter: /.*/, namespace: 'rookiedsh-test' }, () => ({
      contents: "export const app = { getPath: () => process.env.ROOKIE_DSH_DATA_DIR, getVersion: () => '0.7.2-test', getLocale: () => 'en-US' };",
      loader: 'js',
    }));
  },
};

try {
  await esbuild.build({
    stdin: {
      contents: `
        export * from './src/main/database/database.ts';
        export * from './src/main/core/store/coreStore.ts';
        export * from './src/main/platform/workspace/workspaceService.ts';
        export * from './src/main/platform/tasks/taskService.ts';
        export * from './src/main/platform/runs/runService.ts';
        export * from './src/main/platform/events/eventBus.ts';
        export * from './src/main/runtime/execution/ExecutionService.ts';
        export * from './src/main/runtime/RuntimeOperationCoordinator.ts';
      `,
      resolveDir: root,
      sourcefile: 'execution-entry.ts',
    },
    outfile: bundlePath,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    plugins: [electronMock],
  });
  const api = await import(pathToFileURL(bundlePath).href);
  api.__resetDatabaseForTests();

  const timestamp = '2026-08-24T00:00:00.000Z';
  api.updateCoreSnapshot((database) => {
    database.runtimeInstances.push({ id: 'codex', type: 'codex', version: '0.130.0-alpha.5', status: 'STOPPED', capabilities: ['structured-execution'], nativeMetadata: {}, createdAt: timestamp, updatedAt: timestamp });
  });
  const workspace = api.createPlatformWorkspace({ name: 'Execution Test', path: 'C:\\RookieDSH', metadata: {} });
  const task = api.createPlatformTask({ workspaceId: workspace.id, title: 'Read-only smoke task', description: 'Inspect the workspace without changing files.', runtimeId: 'codex' });
  api.updatePlatformTask(task.id, { status: 'READY' });

  let launchCount = 0;
  let persistedBeforeLaunch = false;
  const session = { runtimeId: 'codex', adapterKind: 'codex-app-server', nativeSessionId: 'thread-1', nativeThreadId: 'thread-1', nativeRunId: 'turn-1', adoptedAt: timestamp, provenance: 'created' };
  const port = {
    async capabilities() {
      return { runtimeId: 'codex', adapterKind: 'codex-app-server', dshVersion: '0.130.0-alpha.5', checkedAt: timestamp, createSession: 'SUPPORTED', submitInput: 'SUPPORTED', queryState: 'SUPPORTED', subscribeEvents: 'SUPPORTED', cancel: 'SUPPORTED', resume: 'UNKNOWN', permissionInput: 'UNKNOWN', source: 'test', compatibilityWarning: null };
    },
    async create(request) {
      launchCount += 1;
      persistedBeforeLaunch = api.getCoreSnapshot().runs.some((run) => run.taskId === request.taskId && run.metadata.dispatchKey === request.metadata.dispatchKey);
      return { accepted: true, state: 'ACCEPTED', session, error: null };
    },
    async query() { return { session, state: 'UNKNOWN', error: null, observedAt: timestamp }; },
    async control() { return { accepted: true, state: 'ACCEPTED', error: null }; },
    async *subscribe() {
      await new Promise((resolve) => setTimeout(resolve, 30));
      yield { sequence: 'native-1', timestamp, type: 'execution.succeeded', session, payload: { resultSummary: 'Read-only result' } };
    },
  };
  const adapter = { getExecutionPort: () => port, stop: async () => undefined };
  const service = new api.ExecutionService(new Map([['codex', adapter]]), new api.RuntimeOperationCoordinator());
  const result = await service.startRun(task.id);
  assert.equal(result.run.status, 'RUNNING');
  assert.equal(persistedBeforeLaunch, true, 'dispatchKey must be durable before create()');
  assert.equal(launchCount, 1);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(api.getPlatformRun(result.run.id).status, 'SUCCEEDED');
  assert.equal(api.getPlatformRun(result.run.id).resultSummary, 'Read-only result');
  assert.ok(api.getCoreSnapshot().events.some((event) => event.type === 'execution.succeeded'));

  const secondTask = api.createPlatformTask({ workspaceId: workspace.id, title: 'Duplicate guard', description: 'No changes.', runtimeId: 'codex' });
  api.updatePlatformTask(secondTask.id, { status: 'READY' });
  await service.startRun(secondTask.id);
  await assert.rejects(() => service.startRun(secondTask.id), /executable|already|active|preflight/i);
  assert.equal(launchCount, 2, 'preflight must prevent a duplicate external launch');

  const uncertainTask = api.createPlatformTask({ workspaceId: workspace.id, title: 'Uncertain dispatch', description: 'No changes.', runtimeId: 'codex' });
  api.updatePlatformTask(uncertainTask.id, { status: 'READY' });
  const uncertainPort = { ...port, async create() { const error = new Error('ack timeout'); error.uncertain = true; throw error; } };
  const uncertainService = new api.ExecutionService(new Map([['codex', { getExecutionPort: () => uncertainPort, stop: async () => undefined }]]), new api.RuntimeOperationCoordinator());
  const uncertain = await uncertainService.startRun(uncertainTask.id);
  assert.equal(uncertain.run.status, 'UNKNOWN', 'uncertain dispatch must not be retried or marked failed');

  const unsupportedTask = api.createPlatformTask({ workspaceId: workspace.id, title: 'Unsupported', description: 'No changes.', runtimeId: 'codex' });
  api.updatePlatformTask(unsupportedTask.id, { status: 'READY' });
  const unsupported = { ...port, async capabilities() { return { ...(await port.capabilities()), createSession: 'UNSUPPORTED' }; } };
  const unsupportedService = new api.ExecutionService(new Map([['codex', { getExecutionPort: () => unsupported, stop: async () => undefined }]]), new api.RuntimeOperationCoordinator());
  const preflight = await unsupportedService.preflight(unsupportedTask.id);
  assert.equal(preflight.ok, false);
  assert.equal(launchCount, 2, 'unsupported runtime must not launch externally');

  await new Promise((resolve) => setTimeout(resolve, 75));

  console.log('Codex execution foundation smoke test passed.');
} finally {
  delete process.env.ROOKIE_DSH_DATA_DIR;
  await fs.rm(tempDirectory, { recursive: true, force: true });
}
