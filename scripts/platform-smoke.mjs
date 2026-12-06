import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'rookiedsh-platform-'));
const projectionPath = path.join(tempDirectory, 'resourceProjection.cjs');
const bindingPath = path.join(tempDirectory, 'bindingProjection.cjs');

try {
  await Promise.all([
    esbuild.build({ entryPoints: [path.join(root, 'src/main/platform/resources/resourceProjection.ts')], outfile: projectionPath, bundle: true, format: 'cjs', platform: 'node', target: 'node20' }),
    esbuild.build({ entryPoints: [path.join(root, 'src/main/platform/binding/bindingProjection.ts')], outfile: bindingPath, bundle: true, format: 'cjs', platform: 'node', target: 'node20' }),
  ]);
  const projection = await import(pathToFileURL(projectionPath).href);
  const bindings = await import(pathToFileURL(bindingPath).href);
  const database = {
    workspaces: [{ id: 'workspace-1', name: 'RookieDSH', path: 'C:\\RookieDSH', createdAt: '2026-08-22T00:00:00.000Z', updatedAt: '2026-08-22T00:00:00.000Z', metadata: {}, runtimeId: 'deepseek-harness', modelEndpointId: 'lmstudio' }],
    runtimeModelBindings: [],
  };
  const resources = projection.projectPlatformResources({
    runtimes: [{ id: 'deepseek-harness', type: 'deepseek-harness', version: '0.1.1-rc.1', status: 'RUNNING', capabilities: ['web'], nativeMetadata: {}, createdAt: database.workspaces[0].createdAt, updatedAt: database.workspaces[0].updatedAt }],
    endpoints: [{ id: 'lmstudio', name: 'LM Studio LAN', type: 'lan', protocol: 'openai-compatible', baseUrl: 'http://127.0.0.1:1234/v1', status: 'ONLINE', lastKnownStatus: 'ONLINE', models: ['qwen3.8-27b'], modelStates: { 'qwen3.8-27b': 'DISCOVERED' }, supportsLoadedModelQuery: false, lastCheckedAt: database.workspaces[0].updatedAt, lastSuccessAt: database.workspaces[0].updatedAt, lastError: null, error: null, createdAt: database.workspaces[0].createdAt, updatedAt: database.workspaces[0].updatedAt }],
    workspaces: database.workspaces,
  });
  assert.equal(resources.filter((resource) => resource.type === 'RUNTIME').length, 1);
  assert.equal(resources.filter((resource) => resource.type === 'MODEL_ENDPOINT').length, 1);
  assert.equal(resources.find((resource) => resource.type === 'MODEL')?.status, 'DISCOVERED');
  assert.equal(resources.find((resource) => resource.type === 'WORKSPACE')?.metadata.runtimeId, 'deepseek-harness');
  const platformBindings = bindings.projectPlatformBindings(database);
  assert.equal(platformBindings.length, 2);
  assert.equal(platformBindings.find((binding) => binding.type === 'WORKSPACE_RUNTIME')?.targetId, 'deepseek-harness');
  assert.equal(platformBindings.find((binding) => binding.type === 'WORKSPACE_MODEL')?.targetId, 'lmstudio');
  console.log('Platform foundation smoke test passed.');
} finally {
  await fs.rm(tempDirectory, { recursive: true, force: true });
}
