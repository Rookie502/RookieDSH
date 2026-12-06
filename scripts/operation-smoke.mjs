import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'rookiedsh-operation-'));
const bundlePath = path.join(tempDirectory, 'coreOperations.cjs');

try {
  await esbuild.build({
    entryPoints: [path.join(root, 'src/main/core/store/coreOperations.ts')],
    outfile: bundlePath,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
  });
  const operations = await import(pathToFileURL(bundlePath).href);
  const timestamp = '2026-08-22T00:00:00.000Z';
  const database = {
    storageFormat: 'json-v1',
    schemaVersion: 8,
    workspaces: [],
    tasks: [],
    runs: [],
    events: [],
    runtimeInstances: [{ id: 'deepseek-harness' }],
    modelEndpoints: [{ id: 'endpoint-1', name: 'Smoke endpoint', type: 'local', protocol: 'openai-compatible', baseUrl: 'http://127.0.0.1:1234/v1', status: 'UNKNOWN', lastKnownStatus: 'UNKNOWN', models: ['qwen-smoke'], modelStates: {}, supportsLoadedModelQuery: false, lastCheckedAt: null, lastSuccessAt: null, lastError: null, error: null, createdAt: timestamp, updatedAt: timestamp }],
    softwareVersions: [],
    updateChecks: [],
    updateHistory: [],
    runtimeModelBindings: [{ id: 'binding-1', runtimeId: 'deepseek-harness', endpointId: 'endpoint-1', nativeProviderId: 'smoke', modelId: 'qwen-smoke', status: 'SYNCED', lastSyncedAt: timestamp, lastError: null }],
    resources: [],
    bindings: [],
    capabilities: [],
    taskMetadata: {},
    runMetadata: {},
  };

  const workspace = operations.createWorkspaceRecord(database, { name: 'Operations', path: 'C:\\Operations' }, 'workspace-1', timestamp);
  const task = operations.createTaskRecord(database, {
    workspaceId: workspace.id,
    title: 'Operational foundation task',
    priority: 'HIGH',
    runtimeId: 'deepseek-harness',
    modelBindingId: 'binding-1',
  }, 'task-1', timestamp);
  operations.updateTaskRecord(database, task.id, { status: 'READY' }, timestamp);
  const run = operations.createRunRecord(database, {
    taskId: task.id,
    runtimeType: 'dsh',
    runtimeId: 'deepseek-harness',
    modelBindingId: task.modelBindingId,
  }, 'run-1', timestamp);
  operations.updateRunRecord(database, run.id, { status: 'RUNNING' }, timestamp);
  operations.createEventRecord(database, {
    source: 'platform',
    type: 'run.started',
    entityId: run.id,
    severity: 'INFO',
    payload: { taskId: task.id },
  }, 'event-1', timestamp);

  const overview = operations.getOverview(database);
  assert.equal(task.status, 'READY');
  assert.equal(run.status, 'RUNNING');
  assert.equal(run.workspaceId, workspace.id);
  assert.deepEqual(database.taskMetadata[task.id], {});
  assert.equal(overview.activeTaskCount, 1);
  assert.equal(overview.runningTaskCount, 0);
  assert.equal(overview.activeRunCount, 1);
  assert.equal(overview.latestEvent?.type, 'run.started');
  assert.equal(overview.latestEvent?.entityId, run.id);
  console.log('Operational foundation smoke test passed.');
} finally {
  await fs.rm(tempDirectory, { recursive: true, force: true });
}
