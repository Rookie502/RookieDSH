import { app, BrowserView, BrowserWindow, dialog, ipcMain, Menu, screen, type MessageBoxOptions } from 'electron';
import path from 'node:path';
import {
  CONTROL_CENTER_WIDTH_DEFAULT,
  CONTROL_CENTER_WIDTH_MAX,
  CONTROL_CENTER_WIDTH_MIN,
  type Language,
  type RookieDshConfig,
  type UpdateConfig,
} from '@shared/configTypes';
import type {
  ControlCenterState,
  FloatingPosition,
  ModelEndpointInput,
  ShellPage,
  TaskStatusUpdateInput,
  TaskUpdateInput,
  WorkspaceBindingInput,
  WorkspaceCreateInput,
  TaskCreateInput,
  RunCreateInput,
  RunUpdateInput,
  CoreEvent,
  RuntimeBindingInput,
  RuntimeOutputBatch,
  PlatformBindingInput,
  PlatformWorkspaceCreateInput,
  PlatformWorkspaceUpdateInput,
} from '@shared/types';
import { getConfig, saveConfig } from './config/configManager';
import {
  getCoreOverview,
  getRun,
  getTask,
  getWorkspace,
  listEvents,
  listRuns,
  listTasks,
  listWorkspaces,
  recordEvent,
} from './core/services/coreService';
import {
  platformBindingCreate,
  platformBindingRemove,
  platformBindingsList,
  platformModelsList,
  platformOverview,
  platformResourcesList,
  platformRuntimeList,
  platformWorkspaceBind,
  platformWorkspaceBindCore,
  platformWorkspaceCreate,
  platformWorkspaceDelete,
  platformWorkspaceList,
  platformWorkspaceUpdate,
  platformTaskCreate,
  platformTaskGet,
  platformTaskList,
  platformTaskUpdate,
  platformRunCreate,
  platformRunGet,
  platformRunList,
  platformRunUpdate,
  platformRunPreflight,
  platformEventList,
} from './platform/services/platformService';
import { subscribePlatformEvents } from './platform/events/eventBus';
import { getDiagnostics, recordRuntimeStatus } from './diagnostics/diagnosticsManager';
import {
  addModelEndpoint,
  checkModelEndpoint,
  discoverModelEndpoint,
  listModelEndpoints,
  removeModelEndpoint,
} from './models/ModelRegistry';
import {
  cleanupDshSync,
  getRuntimeLogs,
  getRuntimeStatus,
  markRuntimePageReady,
  onDshOutputChanged,
  onDshStatusChanged,
  startRuntime,
  stopRuntime,
} from './runtime/RuntimeManager';
import { checkDeepSeekHarnessVersion, listRuntimeInstances, syncCodexRuntime, syncDeepSeekHarnessRuntime } from './runtime/RuntimeRegistry';
import { DeepSeekHarnessAdapter } from './runtime/adapters/DeepSeekHarnessAdapter';
import { CodexAdapter } from './runtime/adapters/CodexAdapter';
import { ExecutionService } from './runtime/execution/ExecutionService';
import { DshProviderBridge } from './runtime/dsh/DshProviderBridge';
import { UpdateExecutor } from './updates/UpdateExecutor';
import { checkForUpdates, getUpdateStatus } from './updates/updateManager';
import { RuntimeOperationCoordinator } from './runtime/RuntimeOperationCoordinator';

const isDev = !app.isPackaged;
const DEV_SERVER_URL = process.env.ROOKIE_DSH_DEV_SERVER_URL ?? 'http://localhost:5173';
const STARTUP_STARTED_AT = Number(process.env.ROOKIE_DSH_DEV_STARTED_AT) || Date.now();
const FLOATING_EDGE_GAP = 16;
const FLOATING_BUTTON_SIZE = 56;
const FLOATING_VIEW_SIZE = FLOATING_BUTTON_SIZE;
const HARNESS_LOAD_RETRY_LIMIT = 1;
const HARNESS_LOAD_RETRY_DELAY_MS = 300;

let mainWindow: BrowserWindow | null = null;
let harnessView: BrowserView | null = null;
let floatingView: BrowserView | null = null;
let controlCenterView: BrowserView | null = null;
let harnessAttached = false;
let floatingAttached = false;
let controlCenterAttached = false;
let harnessNeedsReload = true;
let harnessLoadRetryCount = 0;
let harnessLoadRetryTimer: NodeJS.Timeout | null = null;
let harnessLoadAttempt = 0;
let currentShellPage: ShellPage = 'harness';
let controlCenterState: ControlCenterState = 'CLOSED';
let controlCenterWidth = CONTROL_CENTER_WIDTH_DEFAULT;
let floatingDragTimer: NodeJS.Timeout | null = null;
let floatingDragOrigin: {
  cursorX: number;
  cursorY: number;
  position: FloatingPosition;
} | null = null;
let floatingPosition: FloatingPosition = {
  right: FLOATING_EDGE_GAP,
  bottom: FLOATING_EDGE_GAP,
};

const runtimeOperationCoordinator = new RuntimeOperationCoordinator();
const codexAdapter = new CodexAdapter();
const executionService = new ExecutionService(
  new Map([['codex', codexAdapter]]),
  runtimeOperationCoordinator,
);

const runtimeUpdateExecutor = new UpdateExecutor({
  requestConfirmation: async (check) => {
    const parent = mainWindow && !mainWindow.isDestroyed()
      ? mainWindow
      : BrowserWindow.getFocusedWindow() ?? undefined;
    const options: MessageBoxOptions = {
      type: 'warning',
      title: 'Update DeepSeek Harness',
      message: 'A DeepSeek Harness runtime update is available.',
      detail: `Installed: ${check.installedVersion ?? 'unknown'}\nLatest: ${check.latestVersion ?? 'unknown'}\n\nRookieDSH will stop the runtime, back up the current package, install the update, verify it and restart the runtime.`,
      buttons: ['Update Runtime', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    };
    const result = parent
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options);
    return result.response === 0;
  },
  onProgress: (progress) => broadcastUpdateProgress(progress),
});

const dshProviderBridge = new DshProviderBridge();
const deepSeekHarnessAdapter = new DeepSeekHarnessAdapter(dshProviderBridge);

function broadcastRuntimeStatus(info: ReturnType<typeof getRuntimeStatus>): void {
  const targets = [
    ...BrowserWindow.getAllWindows().map((win) => win.webContents),
    floatingView?.webContents,
    controlCenterView?.webContents,
  ];
  for (const contents of targets) {
    if (contents && !contents.isDestroyed()) contents.send('runtime:statusChanged', info);
  }
}

function broadcastRuntimeOutput(batch: RuntimeOutputBatch): void {
  const targets = [
    ...BrowserWindow.getAllWindows().map((win) => win.webContents),
    floatingView?.webContents,
    controlCenterView?.webContents,
  ];
  for (const contents of targets) {
    if (contents && !contents.isDestroyed()) contents.send('runtime:outputChanged', batch);
  }
}

function broadcastUpdateProgress(progress: ReturnType<typeof runtimeUpdateExecutor.getProgress>): void {
  const targets = [
    ...BrowserWindow.getAllWindows().map((win) => win.webContents),
    floatingView?.webContents,
    controlCenterView?.webContents,
  ];
  for (const contents of targets) {
    if (contents && !contents.isDestroyed()) contents.send('updates:progressChanged', progress);
  }
}

function broadcastPlatformEvent(event: CoreEvent): void {
  const targets = [
    ...BrowserWindow.getAllWindows().map((win) => win.webContents),
    floatingView?.webContents,
    controlCenterView?.webContents,
  ];
  for (const contents of targets) {
    if (contents && !contents.isDestroyed()) contents.send('platform:event', event);
  }
}

subscribePlatformEvents(broadcastPlatformEvent);

function updateHarnessBounds(): void {
  if (!mainWindow || mainWindow.isDestroyed() || !harnessView || harnessView.webContents.isDestroyed()) return;

  const { width, height } = mainWindow.getContentBounds();
  harnessView.setBounds({
    x: 0,
    y: 0,
    width,
    height,
  });
}

function updateFloatingBounds(): void {
  if (!mainWindow || mainWindow.isDestroyed() || !floatingView || floatingView.webContents.isDestroyed()) return;

  const { width, height } = mainWindow.getContentBounds();
  const viewWidth = FLOATING_VIEW_SIZE;
  const viewHeight = FLOATING_VIEW_SIZE;
  floatingView.setBounds({
    x: Math.max(0, width - floatingPosition.right - viewWidth),
    y: Math.max(0, height - floatingPosition.bottom - viewHeight),
    width: viewWidth,
    height: viewHeight,
  });
}

function updateControlCenterBounds(): void {
  if (!mainWindow || mainWindow.isDestroyed() || !controlCenterView || controlCenterView.webContents.isDestroyed()) return;
  if (!controlCenterAttached || controlCenterState !== 'OPEN') return;

  const { width, height } = mainWindow.getContentBounds();
  const panelWidth = controlCenterWidth;
  controlCenterView.setBounds({
    x: Math.max(0, width - panelWidth),
    y: 0,
    width: Math.min(panelWidth, width),
    height,
  });
}

function clampControlCenterWidth(value: number): number {
  return Math.min(
    CONTROL_CENTER_WIDTH_MAX,
    Math.max(CONTROL_CENTER_WIDTH_MIN, Math.round(value)),
  );
}

function setControlCenterWidth(width: number, persist: boolean): number {
  if (!Number.isFinite(width)) return controlCenterWidth;
  const nextWidth = clampControlCenterWidth(width);
  controlCenterWidth = nextWidth;

  if (persist) {
    const config = getConfig();
    saveConfig({
      ...config,
      controlCenter: {
        ...config.controlCenter,
        width: nextWidth,
      },
    });
  }

  updateControlCenterBounds();
  return nextWidth;
}

function bringFloatingViewToFront(): void {
  if (!mainWindow || mainWindow.isDestroyed() || !floatingView || floatingView.webContents.isDestroyed()) return;
  if (floatingAttached) {
    try {
      mainWindow.removeBrowserView(floatingView);
    } catch {
      floatingAttached = false;
    }
  }
  try {
    mainWindow.addBrowserView(floatingView);
  } catch {
    return;
  }
  floatingAttached = true;
  updateFloatingBounds();
}

function bringControlCenterViewToFront(): void {
  if (
    !mainWindow
    || mainWindow.isDestroyed()
    || !controlCenterView
    || controlCenterView.webContents.isDestroyed()
    || controlCenterState !== 'OPEN'
  ) return;

  if (controlCenterAttached) {
    try {
      mainWindow.removeBrowserView(controlCenterView);
    } catch {
      controlCenterAttached = false;
    }
  }
  try {
    mainWindow.addBrowserView(controlCenterView);
  } catch {
    return;
  }
  controlCenterAttached = true;
  updateControlCenterBounds();
}

function showControlCenterView(): void {
  bringControlCenterViewToFront();
  bringFloatingViewToFront();
}

function hideControlCenterView(): void {
  if (!mainWindow || mainWindow.isDestroyed() || !controlCenterView || !controlCenterAttached) return;
  try {
    mainWindow.removeBrowserView(controlCenterView);
  } catch {
    // The BrowserView may already be detached during window teardown.
  }
  controlCenterAttached = false;
}

function isSameHarnessUrl(left: string, right: string): boolean {
  try {
    return new URL(left).href === new URL(right).href;
  } catch {
    return left === right;
  }
}

function setControlCenterState(nextState: ControlCenterState): void {
  if (controlCenterState === nextState) return;
  controlCenterState = nextState;

  if (nextState === 'OPEN') showControlCenterView();
  else hideControlCenterView();

  const targets = [floatingView?.webContents, controlCenterView?.webContents];
  for (const contents of targets) {
    if (contents && !contents.isDestroyed()) contents.send('shell:controlCenterStateChanged', controlCenterState);
  }
}

function showHarnessView(): void {
  if (!mainWindow || mainWindow.isDestroyed() || !harnessView || harnessView.webContents.isDestroyed()) return;
  if (!harnessAttached) {
    try {
      mainWindow.addBrowserView(harnessView);
    } catch {
      return;
    }
    harnessAttached = true;
  }
  updateHarnessBounds();
  const configuredUrl = getConfig().harness.url;
  const currentUrl = harnessView.webContents.getURL();
  if (harnessNeedsReload || !isSameHarnessUrl(currentUrl, configuredUrl)) loadHarnessPage(harnessNeedsReload);
  if (controlCenterState === 'OPEN') bringControlCenterViewToFront();
  bringFloatingViewToFront();
}

function hideHarnessView(): void {
  if (!mainWindow || mainWindow.isDestroyed() || !harnessView || !harnessAttached) return;
  try {
    mainWindow.removeBrowserView(harnessView);
  } catch {
    // The window may already be destroying.
  }
  harnessAttached = false;
}

function clearHarnessLoadRetry(): void {
  if (harnessLoadRetryTimer) clearTimeout(harnessLoadRetryTimer);
  harnessLoadRetryTimer = null;
}

function loadHarnessPage(force: boolean): void {
  if (!harnessView || harnessView.webContents.isDestroyed()) return;
  const configuredUrl = getConfig().harness.url;
  const currentUrl = harnessView.webContents.getURL();
  if (!force && !harnessNeedsReload && isSameHarnessUrl(currentUrl, configuredUrl)) return;

  harnessNeedsReload = false;
  const attempt = ++harnessLoadAttempt;
  void harnessView.webContents.loadURL(configuredUrl).catch((error: unknown) => {
    if (attempt !== harnessLoadAttempt || harnessView?.webContents.isDestroyed()) return;
    harnessNeedsReload = true;
    console.error('Harness UI load failed:', error);
  });
}

function scheduleHarnessLoadRetry(reason: string): void {
  harnessNeedsReload = true;
  if (harnessLoadRetryTimer || harnessLoadRetryCount >= HARNESS_LOAD_RETRY_LIMIT) return;
  const runtime = getRuntimeStatus();
  if (runtime.status !== 'RUNNING' && runtime.readiness !== 'WEB_READY' && runtime.readiness !== 'PAGE_READY') return;

  harnessLoadRetryCount += 1;
  console.warn(`RookieDSH: retrying Harness BrowserView load once after ${reason}.`);
  harnessLoadRetryTimer = setTimeout(() => {
    harnessLoadRetryTimer = null;
    if (isQuitting || !harnessView || harnessView.webContents.isDestroyed()) return;
    const currentRuntime = getRuntimeStatus();
    if (currentRuntime.status !== 'RUNNING' && currentRuntime.readiness !== 'WEB_READY' && currentRuntime.readiness !== 'PAGE_READY') return;
    loadHarnessPage(true);
  }, HARNESS_LOAD_RETRY_DELAY_MS);
}

function stopFloatingDrag(): void {
  if (floatingDragTimer) clearInterval(floatingDragTimer);
  floatingDragTimer = null;
  floatingDragOrigin = null;
}

function updateFloatingDrag(): void {
  if (!mainWindow || mainWindow.isDestroyed() || !floatingDragOrigin) return;

  const cursor = screen.getCursorScreenPoint();
  const { width, height } = mainWindow.getContentBounds();
  const maxRight = Math.max(FLOATING_EDGE_GAP, width - FLOATING_BUTTON_SIZE - FLOATING_EDGE_GAP);
  const maxBottom = Math.max(FLOATING_EDGE_GAP, height - FLOATING_BUTTON_SIZE - FLOATING_EDGE_GAP);
  const nextPosition: FloatingPosition = {
    right: Math.min(
      Math.max(FLOATING_EDGE_GAP, floatingDragOrigin.position.right - (cursor.x - floatingDragOrigin.cursorX)),
      maxRight,
    ),
    bottom: Math.min(
      Math.max(FLOATING_EDGE_GAP, floatingDragOrigin.position.bottom - (cursor.y - floatingDragOrigin.cursorY)),
      maxBottom,
    ),
  };

  if (nextPosition.right === floatingPosition.right && nextPosition.bottom === floatingPosition.bottom) return;
  floatingPosition = nextPosition;
  updateFloatingBounds();
}

function disposeEmbeddedViews(): void {
  stopFloatingDrag();
  clearHarnessLoadRetry();
  harnessLoadAttempt += 1;

  const win = mainWindow;
  if (!win || win.isDestroyed()) {
    harnessView = null;
    floatingView = null;
    controlCenterView = null;
    harnessAttached = false;
    floatingAttached = false;
    controlCenterAttached = false;
    return;
  }

  if (harnessView) {
    if (!harnessView.webContents.isDestroyed()) harnessView.webContents.stop();
    if (harnessAttached) {
      try {
        win.removeBrowserView(harnessView);
      } catch {
        // The BrowserView may already be detached during window teardown.
      }
    }
    harnessAttached = false;
  }
  if (floatingView) {
    if (!floatingView.webContents.isDestroyed()) floatingView.webContents.stop();
    if (floatingAttached) {
      try {
        win.removeBrowserView(floatingView);
      } catch {
        // The BrowserView may already be detached during window teardown.
      }
    }
    floatingAttached = false;
    floatingView = null;
  }
  if (controlCenterView) {
    if (!controlCenterView.webContents.isDestroyed()) controlCenterView.webContents.stop();
    if (controlCenterAttached) {
      try {
        win.removeBrowserView(controlCenterView);
      } catch {
        // The BrowserView may already be detached during window teardown.
      }
    }
    controlCenterAttached = false;
    controlCenterView = null;
  }
  harnessView = null;
}

function createHarnessView(): BrowserView {
  if (harnessView && !harnessView.webContents.isDestroyed()) return harnessView;

  const view = new BrowserView({
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  view.webContents.on('did-start-loading', () => {
    console.log('RookieDSH: Harness BrowserView started loading.');
  });
  view.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(getConfig().harness.url)) event.preventDefault();
  });
  view.webContents.on('did-fail-load', (_event, errorCode, errorDescription) => {
    console.error(`Harness UI failed to load (${errorCode}): ${errorDescription}`);
    scheduleHarnessLoadRetry(`did-fail-load ${errorCode}`);
  });
  view.webContents.on('render-process-gone', (_event, details) => {
    console.error(`Harness BrowserView render process gone (${details.reason}).`);
    scheduleHarnessLoadRetry(`render-process-gone ${details.reason}`);
  });
  view.webContents.on('did-finish-load', () => {
    harnessNeedsReload = false;
    harnessLoadRetryCount = 0;
    clearHarnessLoadRetry();
    markRuntimePageReady();
    console.log(`ROOKIE_DSH_METRIC harness-ready-ms=${Date.now() - STARTUP_STARTED_AT}`);
  });
  harnessView = view;
  return view;
}

function createFloatingView(win: BrowserWindow): BrowserView {
  const view = new BrowserView({
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  floatingView = view;
  win.addBrowserView(view);
  floatingAttached = true;
  updateFloatingBounds();
  const floatingPage = isDev
    ? view.webContents.loadURL(`${DEV_SERVER_URL}/floating.html`)
    : view.webContents.loadFile(path.join(__dirname, '../renderer/floating.html'));
  floatingPage.catch((error: unknown) => {
    console.error('Floating action button load failed:', error);
  });
  return view;
}

function createControlCenterView(win: BrowserWindow): BrowserView {
  const view = new BrowserView({
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  controlCenterView = view;
  // Keep the overlay detached until Main toggles it open. This is explicit
  // because BrowserView attachment is a window concern, not a renderer concern.
  try {
    win.removeBrowserView(view);
  } catch {
    // A newly created view is normally already detached.
  }
  const controlCenterPage = isDev
    ? view.webContents.loadURL(`${DEV_SERVER_URL}/controlCenter.html`)
    : view.webContents.loadFile(path.join(__dirname, '../renderer/controlCenter.html'));
  controlCenterPage.catch((error: unknown) => {
    console.error('Control Center load failed:', error);
  });
  return view;
}

function createMainWindow(config: RookieDshConfig): BrowserWindow {
  controlCenterWidth = clampControlCenterWidth(config.controlCenter.width);
  const win = new BrowserWindow({
    width: config.window.width,
    height: config.window.height,
    minWidth: 960,
    minHeight: 640,
    title: 'RookieDSH',
    show: true,
    backgroundColor: '#1e1f24',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow = win;
  createHarnessView();
  createFloatingView(win);
  createControlCenterView(win);
  win.webContents.on('did-finish-load', () => {
    console.log(`ROOKIE_DSH_METRIC electron-ready-ms=${Date.now() - STARTUP_STARTED_AT}`);
  });
  win.on('resize', () => {
    updateHarnessBounds();
    updateControlCenterBounds();
    updateFloatingBounds();
  });

  if (isDev) {
    win.loadURL(DEV_SERVER_URL);
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  win.show();
  win.focus();
  if (process.platform === 'win32') win.moveTop();

  return win;
}

ipcMain.handle('runtime:start', async () => {
  await runtimeOperationCoordinator.run('START', () => deepSeekHarnessAdapter.start());
});

ipcMain.handle('runtime:stop', async () => {
  await runtimeOperationCoordinator.run('STOP', () => deepSeekHarnessAdapter.stop());
});

ipcMain.handle('runtime:restart', async () => {
  await runtimeOperationCoordinator.run('RESTART', () => deepSeekHarnessAdapter.restart());
});

ipcMain.handle('runtime:getStatus', () => deepSeekHarnessAdapter.getStatus());
ipcMain.handle('runtime:getLogs', () => getRuntimeLogs());
ipcMain.handle('runtime:getDiagnostics', () => getDiagnostics());
ipcMain.handle('runtime:getCapabilities', () => deepSeekHarnessAdapter.getCapabilities());
ipcMain.handle('config:get', () => getConfig());
ipcMain.handle('config:setLanguage', (_event, language: Language) => {
  const config = getConfig();
  return saveConfig({ ...config, language }).language;
});
ipcMain.handle('config:setUpdatePreferences', (_event, updates: UpdateConfig) => {
  const config = getConfig();
  return saveConfig({ ...config, updates }).updates;
});

ipcMain.handle('models:list', () => listModelEndpoints());
ipcMain.handle('models:add', (_event, input: ModelEndpointInput) => addModelEndpoint(input));
ipcMain.handle('models:remove', (_event, id: string) => removeModelEndpoint(id));
ipcMain.handle('models:check', async (_event, id: string) => {
  const before = listModelEndpoints().find((endpoint) => endpoint.id === id);
  const endpoint = await checkModelEndpoint(id);
  if (before?.status !== endpoint.status && (endpoint.status === 'ONLINE' || endpoint.status === 'OFFLINE')) {
    recordEvent({
      source: 'platform',
      type: endpoint.status === 'ONLINE' ? 'model.online' : 'model.offline',
      entityId: endpoint.id,
      payload: { endpointId: endpoint.id, status: endpoint.status },
      severity: endpoint.status === 'ONLINE' ? 'SUCCESS' : 'WARNING',
    });
  }
  return endpoint;
});
ipcMain.handle('models:discover', (_event, id: string) => discoverModelEndpoint(id));
ipcMain.handle('runtime:list', () => listRuntimeInstances());
ipcMain.handle('runtime:checkVersion', async () => {
  const result = await checkDeepSeekHarnessVersion();
  if (result.installedVersion) dshProviderBridge.invalidate();
  return result;
});
ipcMain.handle('runtimeProviders:list', (_event, force = false) => dshProviderBridge.getSnapshot(Boolean(force)));
ipcMain.handle('runtimeProviders:refresh', () => dshProviderBridge.refresh());
ipcMain.handle('runtimeProviders:getModels', (_event, provider?: string) => dshProviderBridge.getProviderModels(provider));
ipcMain.handle('runtimeProviders:discover', (_event, input: { settingsNs: string; provider?: string; baseURL?: string; api?: string }) => dshProviderBridge.discoverRuntimeModels(input));
ipcMain.handle('runtimeProviders:getCredentialStatus', (_event, refs: string[]) => dshProviderBridge.getCredentialStatus(refs));
ipcMain.handle('runtimeProviders:import', (_event, providerId: string) => dshProviderBridge.importProvider(providerId));
ipcMain.handle('runtimeProviders:bind', (_event, input: RuntimeBindingInput) => dshProviderBridge.applyEndpointBinding(input));
ipcMain.handle('runtimeProviders:unbind', (_event, bindingId: string) => dshProviderBridge.removeBinding(bindingId));
ipcMain.handle('runtimeProviders:setCredential', (_event, ref: string, value: string) => dshProviderBridge.setCredential(ref, value));
ipcMain.handle('updates:getStatus', () => getUpdateStatus());
ipcMain.handle('updates:check', () => checkForUpdates());
ipcMain.handle('updates:updateRuntime', async () => {
  const result = await runtimeOperationCoordinator.run('UPDATE', () => runtimeUpdateExecutor.executeRuntimeUpdate());
  dshProviderBridge.invalidate();
  recordEvent({
    source: 'platform',
    type: result.status === 'SUCCESS' ? 'update.completed' : 'update.failed',
    entityId: 'deepseek-harness',
    payload: { status: result.status, error: result.history.error ?? null },
    severity: result.status === 'SUCCESS' ? 'SUCCESS' : 'ERROR',
  });
  return result;
});
ipcMain.handle('updates:getHistory', () => runtimeUpdateExecutor.getHistory());
ipcMain.handle('updates:getProgress', () => runtimeUpdateExecutor.getProgress());

ipcMain.handle('core:overview', () => getCoreOverview());
// Legacy mutation channels intentionally delegate to Platform owners so they
// receive the same validation and atomic audit-event behavior as new IPC.
ipcMain.handle('workspace:create', (_event, input: WorkspaceCreateInput) => platformWorkspaceCreate(input));
ipcMain.handle('workspace:list', () => listWorkspaces());
ipcMain.handle('workspace:get', (_event, id: string) => getWorkspace(id));
ipcMain.handle('workspace:deleteMetadata', (_event, id: string) => platformWorkspaceDelete(id));
ipcMain.handle('workspace:bind', (_event, id: string, input: WorkspaceBindingInput) => platformWorkspaceBindCore(id, input));
ipcMain.handle('task:create', (_event, input: TaskCreateInput) => platformTaskCreate(input));
ipcMain.handle('task:list', (_event, workspaceId?: string) => listTasks(workspaceId));
ipcMain.handle('task:get', (_event, id: string) => getTask(id));
ipcMain.handle('task:updateStatus', (_event, id: string, input: TaskStatusUpdateInput) => platformTaskUpdate(id, { status: input.status }));
ipcMain.handle('run:create', (_event, input: RunCreateInput) => platformRunCreate(input));
ipcMain.handle('run:list', (_event, taskId?: string) => listRuns(taskId));
ipcMain.handle('run:get', (_event, id: string) => getRun(id));
ipcMain.handle('event:list', (_event, limit?: number) => listEvents(limit));

ipcMain.handle('platform:resources:list', () => platformResourcesList());
ipcMain.handle('platform:runtime:list', () => platformRuntimeList());
ipcMain.handle('platform:models:list', () => platformModelsList());
ipcMain.handle('platform:workspace:list', () => platformWorkspaceList());
ipcMain.handle('platform:workspace:create', (_event, input: PlatformWorkspaceCreateInput) => platformWorkspaceCreate(input));
ipcMain.handle('platform:workspace:update', (_event, id: string, input: PlatformWorkspaceUpdateInput) => platformWorkspaceUpdate(id, input));
ipcMain.handle('platform:workspace:deleteMetadata', (_event, id: string) => platformWorkspaceDelete(id));
ipcMain.handle('platform:workspace:bind', (_event, id: string, input: PlatformBindingInput) => platformWorkspaceBind(id, input));
ipcMain.handle('platform:bindings:list', () => platformBindingsList());
ipcMain.handle('platform:bindings:create', (_event, input: PlatformBindingInput) => platformBindingCreate(input));
ipcMain.handle('platform:bindings:remove', (_event, id: string) => platformBindingRemove(id));
ipcMain.handle('platform:overview', () => platformOverview());
ipcMain.handle('platform:tasks:list', (_event, workspaceId?: string) => platformTaskList(workspaceId));
ipcMain.handle('platform:tasks:create', (_event, input: TaskCreateInput) => platformTaskCreate(input));
ipcMain.handle('platform:tasks:get', (_event, id: string) => platformTaskGet(id));
ipcMain.handle('platform:tasks:update', (_event, id: string, input: TaskUpdateInput) => platformTaskUpdate(id, input));
ipcMain.handle('platform:runs:list', (_event, taskId?: string, workspaceId?: string) => platformRunList(taskId, workspaceId));
ipcMain.handle('platform:runs:create', (_event, input: RunCreateInput) => platformRunCreate(input));
ipcMain.handle('platform:runs:get', (_event, id: string) => platformRunGet(id));
ipcMain.handle('platform:runs:update', (_event, id: string, input: RunUpdateInput) => platformRunUpdate(id, input));
ipcMain.handle('platform:runs:preflight', (_event, input: { taskId?: string; runId?: string }) => platformRunPreflight(input));
ipcMain.handle('platform:events:list', (_event, limit?: number) => platformEventList(limit));

ipcMain.handle('execution:preflight', (_event, taskId: string) => executionService.preflight(taskId));
ipcMain.handle('execution:startRun', async (_event, taskId: string) => {
  const result = await executionService.startRun(taskId);
  syncCodexRuntime(codexAdapter.getStatus(), await codexAdapter.getVersion());
  return result;
});
ipcMain.handle('execution:cancelRun', (_event, runId: string) => executionService.cancelRun(runId));

ipcMain.on('shell:setPage', (_event, page: ShellPage) => {
  currentShellPage = page;
  if (page === 'runtime') {
    hideHarnessView();
  } else if (getRuntimeStatus().status === 'RUNNING') {
    showHarnessView();
  }
});

ipcMain.handle('shell:getFloatingPosition', () => ({ ...floatingPosition }));

ipcMain.on('shell:setFloatingPosition', (_event, position: FloatingPosition) => {
  if (!Number.isFinite(position.right) || !Number.isFinite(position.bottom)) return;
  floatingPosition = {
    right: Math.max(FLOATING_EDGE_GAP, position.right),
    bottom: Math.max(FLOATING_EDGE_GAP, position.bottom),
  };
  updateFloatingBounds();
});

ipcMain.on('shell:beginFloatingDrag', () => {
  stopFloatingDrag();
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const cursor = screen.getCursorScreenPoint();
  floatingDragOrigin = {
    cursorX: cursor.x,
    cursorY: cursor.y,
    position: { ...floatingPosition },
  };
  floatingDragTimer = setInterval(updateFloatingDrag, 16);
  updateFloatingDrag();
});

ipcMain.on('shell:endFloatingDrag', () => {
  stopFloatingDrag();
});

ipcMain.on('shell:toggleControlCenter', () => {
  setControlCenterState(controlCenterState === 'OPEN' ? 'CLOSED' : 'OPEN');
});

ipcMain.handle('shell:getControlCenterState', () => controlCenterState);
ipcMain.on('shell:setControlCenterWidth', (_event, width: number) => {
  setControlCenterWidth(width, false);
});
ipcMain.handle('shell:saveControlCenterWidth', (_event, width: number) => (
  setControlCenterWidth(width, true)
));

let lastProjectedRuntimeStatus: string | null = null;

onDshStatusChanged((info) => {
  try {
    syncDeepSeekHarnessRuntime(info);
  } catch (error) {
    console.warn(`RookieDSH: failed to update Runtime registry (${String(error)}).`);
  }
  recordRuntimeStatus(info);
  if (lastProjectedRuntimeStatus !== info.status) {
    lastProjectedRuntimeStatus = info.status;
    try {
      recordEvent({
        source: 'runtime',
        type: info.status === 'RUNNING' ? 'runtime.started' : info.status === 'FAILED' ? 'runtime.failed' : 'runtime.statusChanged',
        payload: {
          status: info.status,
          pid: info.pid,
          url: info.url,
          error: info.error,
        },
        severity: info.status === 'RUNNING' ? 'SUCCESS' : info.status === 'FAILED' ? 'ERROR' : 'INFO',
        nativeId: info.pid ? String(info.pid) : undefined,
      });
    } catch (error) {
      console.warn(`RookieDSH: failed to persist runtime event (${String(error)}).`);
    }
  }
  broadcastRuntimeStatus(info);

  if (
    currentShellPage === 'harness'
    && (info.status === 'RUNNING' || info.readiness === 'WEB_READY' || info.readiness === 'PAGE_READY')
  ) {
    createHarnessView();
    showHarnessView();
  }
  if (info.status === 'STOPPED' || info.status === 'FAILED') {
    harnessNeedsReload = true;
    harnessLoadRetryCount = 0;
    clearHarnessLoadRetry();
    hideHarnessView();
  }
});

onDshOutputChanged((batch) => {
  broadcastRuntimeOutput(batch);
});

function bootstrap(): void {
  const config = getConfig();
  const win = createMainWindow(config);
  try {
    syncDeepSeekHarnessRuntime(getRuntimeStatus());
  } catch (error) {
    console.warn(`RookieDSH: failed to initialize Runtime registry (${String(error)}).`);
  }
  void checkDeepSeekHarnessVersion();
  void codexAdapter.detect().then(async (detected) => {
    if (!detected) return;
    try {
      syncCodexRuntime(codexAdapter.getStatus(), await codexAdapter.getVersion());
    } catch (error) {
      console.warn(`RookieDSH: failed to initialize Codex Runtime registry (${String(error)}).`);
    }
  });
  void executionService.reconcileNonTerminalRuns().catch((error) => {
    console.warn(`RookieDSH: Codex startup reconciliation degraded (${String(error)}).`);
  });
  if (!config.runtime.autoStart) return;

  void runtimeOperationCoordinator.run('START', () => startRuntime()).then(() => {
    if (isQuitting || win.isDestroyed()) return;
    createHarnessView();
    const runtime = getRuntimeStatus();
    if (runtime.status === 'RUNNING' && currentShellPage === 'harness') showHarnessView();
  }).catch((error: unknown) => {
    console.error('Harness runtime failed to start:', error);
    if (!win.isDestroyed()) win.focus();
  });
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  void bootstrap();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

let isQuitting = false;
function requestQuit(): void {
  if (isQuitting) return;

  isQuitting = true;
  void runtimeOperationCoordinator.requestQuit(async () => {
    disposeEmbeddedViews();
    await executionService.shutdown();
    await stopRuntime();
    app.quit();
  }).catch((error: unknown) => {
    console.error(`RookieDSH: quit cleanup failed: ${String(error)}`);
    app.quit();
  });
}

app.on('before-quit', (event) => {
  if (isQuitting) return;

  event.preventDefault();
  requestQuit();
});

process.on('SIGINT', requestQuit);
process.on('SIGTERM', requestQuit);
process.on('exit', cleanupDshSync);
