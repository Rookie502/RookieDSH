import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'rookiedsh-embedding-workspace-'));
const bundlePath = path.join(tempDirectory, 'embedding-workspace.cjs');
process.env.ROOKIE_DSH_DATA_DIR = path.join(tempDirectory, 'data');

const electronMock = {
  name: 'electron-mock',
  setup(build) {
    build.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'rookiedsh-test' }));
    build.onLoad({ filter: /.*/, namespace: 'rookiedsh-test' }, () => ({
      contents: `export const app = { getPath: () => process.env.ROOKIE_DSH_DATA_DIR, getLocale: () => 'en-US' };`,
      loader: 'js',
    }));
  },
};

try {
  await esbuild.build({
    stdin: {
      contents: `
        export { isCurrentRuntimeProcess } from './src/main/runtime/dshProcess.ts';
        export { createPlatformWorkspace, listPlatformWorkspaces } from './src/main/platform/workspace/workspaceService.ts';
      `,
      resolveDir: root,
      sourcefile: 'runtime-embedding-workspace-entry.ts',
    },
    outfile: bundlePath,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    plugins: [electronMock],
  });

  const api = await import(pathToFileURL(bundlePath).href);
  const currentProcess = {};
  const oldProcess = {};
  assert.equal(api.isCurrentRuntimeProcess(7, currentProcess, 7, currentProcess), true);
  assert.equal(api.isCurrentRuntimeProcess(8, currentProcess, 7, currentProcess), false, 'old generation must not mutate current state');
  assert.equal(api.isCurrentRuntimeProcess(7, currentProcess, 7, oldProcess), false, 'old process object must not mutate current state');
  assert.equal(api.isCurrentRuntimeProcess(7, null, 7, currentProcess), false, 'detached process must not be treated as current');

  const workspace = api.createPlatformWorkspace({
    name: 'Canonical Workspace',
    path: 'C:\\CanonicalWorkspace',
    metadata: {},
  });
  const projected = api.listPlatformWorkspaces();
  assert.equal(projected.length, 1);
  assert.equal(projected[0].id, workspace.id, 'Tasks must receive canonical workspace records');
  assert.equal(projected[0].name, 'Canonical Workspace');
  assert.equal(projected[0].runtimeName, null, 'workspace list must not require a runtime binding');
  assert.deepEqual(projected[0].modelNames, []);

  console.log('Runtime embedding and workspace selection smoke test passed.');
} finally {
  delete process.env.ROOKIE_DSH_DATA_DIR;
  await fs.rm(tempDirectory, { recursive: true, force: true });
}
