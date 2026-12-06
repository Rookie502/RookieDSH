import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'rookiedsh-reliability-'));
const bundlePath = path.join(tempDirectory, 'reliability.cjs');
const dataDirectory = path.join(tempDirectory, 'data');
process.env.ROOKIE_DSH_DATA_DIR = dataDirectory;

const electronMock = {
  name: 'electron-mock',
  setup(build) {
    build.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'rookiedsh-test' }));
    build.onLoad({ filter: /.*/, namespace: 'rookiedsh-test' }, () => ({
      contents: `export const app = { getPath: () => process.env.ROOKIE_DSH_DATA_DIR, getVersion: () => '0.7.1-test', getLocale: () => 'en-US' };`,
      loader: 'js',
    }));
  },
};

try {
  await esbuild.build({
    stdin: {
      contents: `
        export * from './src/main/database/database.ts';
        export * from './src/main/database/durableJson.ts';
        export * from './src/main/core/store/coreStore.ts';
        export * from './src/main/platform/workspace/workspaceService.ts';
        export * from './src/main/platform/tasks/taskService.ts';
        export * from './src/main/platform/runs/runService.ts';
        export * from './src/main/platform/resources/resourceService.ts';
        export * from './src/main/platform/binding/bindingService.ts';
        export * from './src/main/platform/events/eventBus.ts';
        export * from './src/main/platform/operations/runPreflight.ts';
        export * from './src/main/models/ModelRegistry.ts';
        export * from './src/main/core/operations/lifecyclePolicy.ts';
      `,
      resolveDir: root,
      sourcefile: 'reliability-entry.ts',
    },
    outfile: bundlePath,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    plugins: [electronMock],
  });
  const api = await import(pathToFileURL(bundlePath).href);
  const timestamp = '2026-08-23T00:00:00.000Z';
  const databaseFile = path.join(dataDirectory, 'rookiedsh.db');

  function reset() {
    api.__resetDatabaseForTests();
  }

  function assertConflict(operation, code) {
    assert.throws(operation, (error) => error && error.conflict?.code === code, `Expected typed conflict ${code}`);
  }

  function seedRuntimeAndBinding() {
    api.updateCoreSnapshot((database) => {
      database.runtimeInstances.push({
        id: 'runtime-1', type: 'test-runtime', version: null, status: 'STOPPED', capabilities: [], nativeMetadata: {}, createdAt: timestamp, updatedAt: timestamp,
      });
      database.modelEndpoints.push({
        id: 'endpoint-1', name: 'Endpoint', type: 'local', protocol: 'openai-compatible', baseUrl: 'http://127.0.0.1:1234/v1', status: 'UNKNOWN', lastKnownStatus: 'UNKNOWN', models: ['model-1'], modelStates: { 'model-1': 'DISCOVERED' }, supportsLoadedModelQuery: false, lastCheckedAt: null, lastSuccessAt: null, lastError: null, error: null, createdAt: timestamp, updatedAt: timestamp,
      });
      database.runtimeModelBindings.push({
        id: 'binding-1', runtimeId: 'runtime-1', endpointId: 'endpoint-1', nativeProviderId: 'native-provider', modelId: 'model-1', status: 'SYNCED', lastSyncedAt: timestamp, lastError: null,
      });
    });
  }

  const taskTransitionCases = [
    { from: 'DRAFT', to: 'READY', runs: [] },
    { from: 'READY', to: 'RUNNING', runs: [{ taskId: 'policy-task', status: 'PREPARING' }] },
    { from: 'RUNNING', to: 'WAITING', runs: [] },
    { from: 'WAITING', to: 'COMPLETED', runs: [] },
  ];
  for (const testCase of taskTransitionCases) {
    assert.equal(
      api.evaluateTaskTransition({ id: 'policy-task', status: testCase.from }, testCase.to, testCase.runs),
      'APPLIED',
      `Task transition ${testCase.from} -> ${testCase.to} must be allowed`,
    );
  }
  assertConflict(
    () => api.evaluateTaskTransition({ id: 'policy-task', status: 'COMPLETED' }, 'READY', []),
    'TASK_TRANSITION_INVALID',
  );
  assertConflict(
    () => api.evaluateTaskTransition({ id: 'policy-task', status: 'READY' }, 'RUNNING', []),
    'TASK_ACTIVE_RUN_REQUIRED',
  );
  assertConflict(
    () => api.evaluateTaskTransition({ id: 'policy-task', status: 'RUNNING' }, 'COMPLETED', [{ taskId: 'policy-task', status: 'RUNNING' }]),
    'TASK_ACTIVE_RUN_CONFLICT',
  );

  const runTransitionCases = [
    ['CREATED', 'PREPARING'],
    ['PREPARING', 'RUNNING'],
    ['RUNNING', 'WAITING_APPROVAL'],
    ['WAITING_APPROVAL', 'PREPARING'],
    ['UNKNOWN', 'RUNNING'],
    ['RUNNING', 'SUCCEEDED'],
  ];
  for (const [from, to] of runTransitionCases) {
    assert.equal(
      api.evaluateRunTransition({ id: 'policy-run', status: from }, to),
      'APPLIED',
      `Run transition ${from} -> ${to} must be allowed`,
    );
  }
  assertConflict(
    () => api.evaluateRunTransition({ id: 'policy-run', status: 'SUCCEEDED' }, 'RUNNING'),
    'RUN_TRANSITION_INVALID',
  );

  reset();
  assert.equal(api.readDatabase().schemaVersion, 9);
  seedRuntimeAndBinding();
  const workspace = api.createPlatformWorkspace({ name: 'Reliability', path: 'C:\\Reliability', metadata: {} });
  const task = api.createPlatformTask({ workspaceId: workspace.id, title: 'Lifecycle', runtimeId: 'runtime-1', modelBindingId: 'binding-1' });
  assert.equal(task.status, 'DRAFT');
  api.updatePlatformTask(task.id, { status: 'READY' });
  const run = api.createPlatformRun({ taskId: task.id, runtimeId: 'runtime-1', modelBindingId: 'binding-1', runtimeType: 'dsh' });
  assert.ok(run.createdAt && run.updatedAt);
  assertConflict(() => api.updatePlatformTask(task.id, { status: 'RUNNING' }), 'TASK_ACTIVE_RUN_REQUIRED');
  api.updatePlatformRun(run.id, { status: 'PREPARING' });
  api.updatePlatformTask(task.id, { status: 'RUNNING' });
  api.updatePlatformRun(run.id, { status: 'RUNNING' });
  assertConflict(() => api.updatePlatformTask(task.id, { status: 'COMPLETED' }), 'TASK_ACTIVE_RUN_CONFLICT');
  const eventCountBeforeNoOp = api.readDatabase().events.length;
  api.updatePlatformRun(run.id, { status: 'RUNNING' });
  assert.equal(api.readDatabase().events.length, eventCountBeforeNoOp, 'same-state callbacks must not duplicate events');
  const preflight = api.validateRunContext(api.getCoreSnapshot(), { runId: run.id });
  assert.equal(preflight.ok, true);
  api.updatePlatformRun(run.id, { status: 'SUCCEEDED' });
  const completedRun = api.getPlatformRun(run.id);
  assert.ok(completedRun?.startedAt && completedRun.endedAt, 'active and terminal transitions must set Run timestamps');
  api.updatePlatformTask(task.id, { status: 'COMPLETED' });
  assertConflict(() => api.updatePlatformRun(run.id, { status: 'RUNNING' }), 'RUN_TRANSITION_INVALID');
  assertConflict(() => api.updatePlatformTask(task.id, { status: 'READY' }), 'TASK_TRANSITION_INVALID');

  const retryTask = api.createPlatformTask({ workspaceId: workspace.id, title: 'Retry uses a new Run', runtimeId: 'runtime-1', modelBindingId: 'binding-1' });
  api.updatePlatformTask(retryTask.id, { status: 'READY' });
  const failedAttempt = api.createPlatformRun({ taskId: retryTask.id, runtimeId: 'runtime-1', modelBindingId: 'binding-1', runtimeType: 'dsh' });
  api.updatePlatformRun(failedAttempt.id, { status: 'PREPARING' });
  api.updatePlatformTask(retryTask.id, { status: 'RUNNING' });
  api.updatePlatformRun(failedAttempt.id, { status: 'RUNNING' });
  api.updatePlatformRun(failedAttempt.id, { status: 'FAILED' });
  const retryAttempt = api.createPlatformRun({ taskId: retryTask.id, runtimeId: 'runtime-1', modelBindingId: 'binding-1', runtimeType: 'dsh' });
  assert.notEqual(retryAttempt.id, failedAttempt.id, 'a retry must create a new Run record');

  const secondTask = api.createPlatformTask({ workspaceId: workspace.id, title: 'Single active', runtimeId: 'runtime-1', modelBindingId: 'binding-1' });
  api.updatePlatformTask(secondTask.id, { status: 'READY' });
  api.createPlatformRun({ taskId: secondTask.id, runtimeId: 'runtime-1', modelBindingId: 'binding-1', runtimeType: 'dsh' });
  assertConflict(() => api.createPlatformRun({ taskId: secondTask.id, runtimeId: 'runtime-1', modelBindingId: 'binding-1', runtimeType: 'dsh' }), 'RUN_ACTIVE_CONFLICT');
  assert.throws(() => api.createPlatformTask({ workspaceId: 'missing-workspace', title: 'Invalid' }), /Workspace not found/i);
  assert.throws(() => api.createPlatformTask({ workspaceId: workspace.id, title: 'Invalid runtime', runtimeId: 'missing-runtime' }), /Runtime not found/i);
  assert.throws(() => api.createPlatformTask({ workspaceId: workspace.id, title: 'Invalid binding', modelBindingId: 'missing-binding' }), /Runtime model binding not found/i);

  const blockedWorkspaceDelete = api.deletePlatformWorkspaceMetadata(workspace.id);
  assert.equal(blockedWorkspaceDelete.outcome, 'REJECTED');
  assert.equal(blockedWorkspaceDelete.conflict?.code, 'WORKSPACE_DELETE_CONFLICT');
  const blockedEndpointDelete = api.removeModelEndpoint('endpoint-1');
  assert.equal(blockedEndpointDelete.outcome, 'REJECTED');
  assert.equal(blockedEndpointDelete.conflict?.code, 'MODEL_ENDPOINT_DELETE_CONFLICT');

  const beforeProjectionRead = JSON.stringify(api.readDatabase());
  api.updateCoreSnapshot((database) => {
    database.resources.push({ id: 'stale-resource', type: 'MODEL_ENDPOINT', name: 'Stale projection', status: 'ONLINE', capabilities: [], metadata: {} });
  });
  assert.equal(api.listPlatformResources().some((resource) => resource.id === 'stale-resource'), false, 'stale persisted projections must not override canonical state');
  api.listPlatformResources();
  api.listPlatformBindings();
  const afterProjectionRead = api.readDatabase();
  assert.equal(JSON.stringify({ ...afterProjectionRead, resources: [] }), JSON.stringify({ ...JSON.parse(beforeProjectionRead), resources: [] }), 'platform projection reads must not mutate persisted state');

  const eventsBeforeReplay = api.readDatabase().events.length;
  const replayOne = api.emitPlatformEvent({ source: 'runtime', type: 'runtime.callbackObserved', entityId: run.id, payload: {}, idempotencyKey: 'native-callback:1' });
  const replayTwo = api.emitPlatformEvent({ source: 'runtime', type: 'runtime.callbackObserved', entityId: run.id, payload: {}, idempotencyKey: 'native-callback:1' });
  assert.equal(replayOne.id, replayTwo.id, 'matching idempotency keys must resolve to the committed event');
  assert.equal(api.readDatabase().events.length, eventsBeforeReplay + 1, 'replayed callbacks must not duplicate persisted events');

  const beforeFailure = api.readDatabase();
  api.__setDatabaseWriterForTests(() => { throw new Error('simulated durable write failure'); });
  assert.throws(() => api.createPlatformTask({ workspaceId: workspace.id, title: 'Must not commit', runtimeId: 'runtime-1', modelBindingId: 'binding-1' }), /simulated durable write failure/);
  api.__setDatabaseWriterForTests();
  const afterFailure = api.readDatabase();
  assert.equal(afterFailure.tasks.length, beforeFailure.tasks.length, 'failed durable write must not commit entity state');
  assert.equal(afterFailure.events.length, beforeFailure.events.length, 'failed durable write must not commit audit event');

  const durableFile = path.join(tempDirectory, 'durable.json');
  api.writeDurableTextWithBackup(durableFile, 'one');
  api.writeDurableTextWithBackup(durableFile, 'two');
  assert.equal(await fs.readFile(durableFile, 'utf8'), 'two');
  assert.equal(await fs.readFile(`${durableFile}.bak`, 'utf8'), 'one');
  const windowsDirectoryFsync = {
    ...api.NODE_DURABLE_FILE_OPERATIONS,
    platform: 'win32',
    openSync(target, mode) {
      if (target === path.dirname(durableFile)) {
        const error = new Error('directory fsync is unsupported on this Windows filesystem');
        error.code = 'EPERM';
        throw error;
      }
      return api.NODE_DURABLE_FILE_OPERATIONS.openSync(target, mode);
    },
  };
  api.writeDurableTextWithBackup(durableFile, 'three', windowsDirectoryFsync);
  assert.equal(await fs.readFile(durableFile, 'utf8'), 'three', 'unsupported directory fsync must not fail the database write');
  assert.throws(() => api.syncDirectoryBestEffort(path.dirname(durableFile), {
    ...windowsDirectoryFsync,
    openSync(target, mode) {
      if (target === path.dirname(durableFile)) {
        const error = new Error('unexpected directory durability failure');
        error.code = 'EIO';
        throw error;
      }
      return api.NODE_DURABLE_FILE_OPERATIONS.openSync(target, mode);
    },
  }), /unexpected directory durability failure/);
  assert.throws(() => api.writeDurableTextWithBackup(durableFile, 'three', {
    ...api.NODE_DURABLE_FILE_OPERATIONS,
    renameSync(source, target) {
      if (target === durableFile) throw new Error('simulated replace failure');
      return api.NODE_DURABLE_FILE_OPERATIONS.renameSync(source, target);
    },
  }), /simulated replace failure/);
  assert.equal(await fs.readFile(durableFile, 'utf8'), 'three', 'replace failure must preserve canonical file');
  assert.throws(() => api.writeDurableTextWithBackup(durableFile, 'three', {
    ...api.NODE_DURABLE_FILE_OPERATIONS,
    writeFileSync() { throw new Error('simulated temp write failure'); },
  }), /simulated temp write failure/);
  assert.equal(await fs.readFile(durableFile, 'utf8'), 'three', 'temp write failure must preserve canonical file');

  await fs.copyFile(databaseFile, `${databaseFile}.bak`);
  reset();
  await fs.writeFile(databaseFile, '{ truncated', 'utf8');
  const recovered = api.readDatabase();
  assert.ok(recovered.events.some((event) => event.type === 'database.recoveredFromBackup'));
  const directoryEntries = await fs.readdir(dataDirectory);
  assert.ok(directoryEntries.some((entry) => entry.startsWith('rookiedsh.db.corrupt-')), 'corrupt primary database must be quarantined');

  const fixtureWorkspace = { id: 'workspace-fixture', name: 'Fixture', path: 'C:\\Fixture', createdAt: timestamp, updatedAt: timestamp, metadata: {} };
  const fixtureBase = { storageFormat: 'json-v1', workspaces: [fixtureWorkspace], tasks: [], runs: [], events: [] };
  const fixtures = [
    { version: 1, document: { ...fixtureBase, schemaVersion: 1 } },
    { version: 4, document: { ...fixtureBase, schemaVersion: 4, runtimeInstances: [], modelEndpoints: [], softwareVersions: [], updateChecks: [], updateHistory: [], runtimeModelBindings: [] } },
    { version: 7, document: { ...fixtureBase, schemaVersion: 7, runtimeInstances: [], modelEndpoints: [], softwareVersions: [], updateChecks: [], updateHistory: [], runtimeModelBindings: [], resources: [], bindings: [], capabilities: [] } },
  ];
  for (const fixture of fixtures) {
    reset();
    await fs.writeFile(databaseFile, `${JSON.stringify(fixture.document)}\n`, 'utf8');
    const migrated = api.readDatabase();
    assert.equal(migrated.schemaVersion, 9, `v${fixture.version} fixture must migrate to v9`);
    assert.equal(migrated.workspaces[0]?.id, fixtureWorkspace.id);
  }
  reset();
  const current = api.readDatabase();
  await fs.writeFile(databaseFile, `${JSON.stringify(current)}\n`, 'utf8');
  api.__setDatabaseWriterForTests(() => { throw new Error('healthy current-schema read must not write'); });
  assert.equal(api.readDatabase().schemaVersion, 9, 'current schema fixture must remain valid');
  api.__resetDatabaseForTests();

  console.log('Pre-execution reliability smoke test passed.');
} finally {
  delete process.env.ROOKIE_DSH_DATA_DIR;
  await fs.rm(tempDirectory, { recursive: true, force: true });
}
