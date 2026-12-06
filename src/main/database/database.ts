import { app } from 'electron';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { CoreDatabaseDocument } from '../core/types/coreTypes';
import { appendEventRecord } from '../core/store/coreOperations';
import { RESOURCE_SCHEMA_VERSION, migrateToResourceSchema } from './migrations/002-resources';
import { UPDATE_HISTORY_SCHEMA_VERSION, migrateToUpdateHistorySchema } from './migrations/003-update-history';
import { migrateToRuntimeBindingsSchema, RUNTIME_BINDINGS_SCHEMA_VERSION } from './migrations/004-runtime-bindings';
import { ENDPOINT_HEALTH_SCHEMA_VERSION, migrateToEndpointHealthSchema } from './migrations/005-endpoint-health';
import { migrateToUpdateOutcomeSchema, UPDATE_OUTCOME_SCHEMA_VERSION } from './migrations/006-update-outcomes';
import { migrateToPlatformFoundationSchema, PLATFORM_SCHEMA_VERSION } from './migrations/007-platform-foundation';
import { migrateToOperationalFoundationSchema, OPERATIONAL_SCHEMA_VERSION } from './migrations/008-operational-foundation';
import { migrateToPreExecutionReliabilitySchema, PRE_EXECUTION_RELIABILITY_SCHEMA_VERSION } from './migrations/009-pre-execution-reliability';
import { durableBackupPath, quarantineDurableFile, writeDurableTextWithBackup } from './durableJson';

const DATABASE_FILE_NAME = 'rookiedsh.db';
const SUPPORTED_SCHEMA_VERSIONS = new Set([
  1,
  RESOURCE_SCHEMA_VERSION,
  UPDATE_HISTORY_SCHEMA_VERSION,
  RUNTIME_BINDINGS_SCHEMA_VERSION,
  ENDPOINT_HEALTH_SCHEMA_VERSION,
  UPDATE_OUTCOME_SCHEMA_VERSION,
  PLATFORM_SCHEMA_VERSION,
  OPERATIONAL_SCHEMA_VERSION,
  PRE_EXECUTION_RELIABILITY_SCHEMA_VERSION,
]);
const CANONICAL_TASK_STATUSES = new Set(['DRAFT', 'READY', 'RUNNING', 'WAITING', 'COMPLETED', 'FAILED', 'CANCELLED']);
const CANONICAL_RUN_STATUSES = new Set(['CREATED', 'PREPARING', 'RUNNING', 'WAITING_APPROVAL', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'UNKNOWN']);

function createEmptyDatabase(): CoreDatabaseDocument {
  return {
    storageFormat: 'json-v1',
    schemaVersion: PRE_EXECUTION_RELIABILITY_SCHEMA_VERSION,
    workspaces: [],
    tasks: [],
    runs: [],
    events: [],
    runtimeInstances: [],
    modelEndpoints: [],
    softwareVersions: [],
    updateChecks: [],
    updateHistory: [],
    runtimeModelBindings: [],
    // Compatibility caches only. Canonical state never reads these for mutation truth.
    resources: [],
    bindings: [],
    capabilities: [],
    taskMetadata: {},
    runMetadata: {},
  };
}

let cachedDatabase: CoreDatabaseDocument | null = null;
let databaseWriter: (filePath: string, contents: string) => void = writeDurableTextWithBackup;

function cloneDatabase(database: CoreDatabaseDocument): CoreDatabaseDocument {
  return JSON.parse(JSON.stringify(database)) as CoreDatabaseDocument;
}

function databasePath(): string {
  const dataDirectory = process.env.ROOKIE_DSH_DATA_DIR?.trim() || app.getPath('userData');
  return path.join(dataDirectory, DATABASE_FILE_NAME);
}

function writeDatabase(database: CoreDatabaseDocument): void {
  databaseWriter(databasePath(), `${JSON.stringify(database, null, 2)}\n`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isMetadata(value: unknown): boolean {
  return isRecord(value) && Object.values(value).every((entry) => (
    typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean' || entry === null
  ));
}

function isDatabaseEnvelope(value: unknown): value is CoreDatabaseDocument {
  if (!isRecord(value)) return false;
  const source = value as Partial<CoreDatabaseDocument>;
  if (source.storageFormat !== 'json-v1' || !SUPPORTED_SCHEMA_VERSIONS.has(source.schemaVersion ?? -1)) return false;
  if (!Array.isArray(source.workspaces) || !Array.isArray(source.tasks) || !Array.isArray(source.runs) || !Array.isArray(source.events)) return false;
  if ((source.schemaVersion ?? 0) >= RESOURCE_SCHEMA_VERSION
    && (!Array.isArray(source.runtimeInstances) || !Array.isArray(source.modelEndpoints) || !Array.isArray(source.softwareVersions) || !Array.isArray(source.updateChecks))) return false;
  if ((source.schemaVersion ?? 0) >= UPDATE_HISTORY_SCHEMA_VERSION && !Array.isArray(source.updateHistory)) return false;
  if ((source.schemaVersion ?? 0) >= RUNTIME_BINDINGS_SCHEMA_VERSION && !Array.isArray(source.runtimeModelBindings)) return false;
  if ((source.schemaVersion ?? 0) >= PLATFORM_SCHEMA_VERSION
    && (!Array.isArray(source.resources) || !Array.isArray(source.bindings) || !Array.isArray(source.capabilities))) return false;
  if ((source.schemaVersion ?? 0) >= OPERATIONAL_SCHEMA_VERSION
    && (!isRecord(source.taskMetadata) || !isRecord(source.runMetadata))) return false;
  return true;
}

function assertUniqueIds(records: unknown[], label: string): Set<string> {
  const ids = new Set<string>();
  for (const record of records) {
    if (!isRecord(record) || typeof record.id !== 'string' || record.id.length === 0) throw new Error(`Invalid ${label} record id.`);
    if (ids.has(record.id)) throw new Error(`Duplicate ${label} id: ${record.id}`);
    ids.add(record.id);
  }
  return ids;
}

/** Validates canonical entities and references after migrations, before accepting data. */
export function validateCanonicalDatabase(database: CoreDatabaseDocument): void {
  if (database.schemaVersion !== PRE_EXECUTION_RELIABILITY_SCHEMA_VERSION) throw new Error('Database did not reach the current schema version.');
  const workspaceIds = assertUniqueIds(database.workspaces, 'Workspace');
  const taskIds = assertUniqueIds(database.tasks, 'Task');
  assertUniqueIds(database.runs, 'Run');
  assertUniqueIds(database.events, 'Event');
  const runtimeIds = assertUniqueIds(database.runtimeInstances, 'Runtime');
  const endpointIds = assertUniqueIds(database.modelEndpoints, 'Model endpoint');
  const runtimeBindingIds = assertUniqueIds(database.runtimeModelBindings, 'Runtime model binding');
  const eventKeys = new Set<string>();

  for (const workspace of database.workspaces) {
    if (!workspace.name || !workspace.path || !isTimestamp(workspace.createdAt) || !isTimestamp(workspace.updatedAt) || !isMetadata(workspace.metadata)) throw new Error(`Malformed Workspace: ${workspace.id}`);
    if (workspace.runtimeId && !runtimeIds.has(workspace.runtimeId)) throw new Error(`Workspace ${workspace.id} references unknown Runtime ${workspace.runtimeId}`);
    if (workspace.modelEndpointId && !endpointIds.has(workspace.modelEndpointId)) throw new Error(`Workspace ${workspace.id} references unknown ModelEndpoint ${workspace.modelEndpointId}`);
  }
  for (const endpoint of database.modelEndpoints) {
    if (!endpoint.name || !endpoint.baseUrl || !Array.isArray(endpoint.models) || !isTimestamp(endpoint.createdAt) || !isTimestamp(endpoint.updatedAt)) throw new Error(`Malformed ModelEndpoint: ${endpoint.id}`);
  }
  for (const runtime of database.runtimeInstances) {
    if (!runtime.type || !isTimestamp(runtime.createdAt) || !isTimestamp(runtime.updatedAt) || !isRecord(runtime.nativeMetadata)) throw new Error(`Malformed Runtime: ${runtime.id}`);
  }
  for (const binding of database.runtimeModelBindings) {
    if (!runtimeIds.has(binding.runtimeId)) throw new Error(`Runtime model binding ${binding.id} references unknown Runtime ${binding.runtimeId}`);
    const endpoint = database.modelEndpoints.find((candidate) => candidate.id === binding.endpointId);
    if (!endpoint) throw new Error(`Runtime model binding ${binding.id} references unknown ModelEndpoint ${binding.endpointId}`);
  }
  for (const binding of database.bindings) {
    if (!binding.id.startsWith('manual:')) continue;
    if (binding.type === 'WORKSPACE_RUNTIME') {
      if (!workspaceIds.has(binding.sourceId) || !runtimeIds.has(binding.targetId)) throw new Error(`Explicit binding ${binding.id} has an invalid Workspace/Runtime reference.`);
    } else if (binding.type === 'WORKSPACE_MODEL') {
      if (!workspaceIds.has(binding.sourceId) || !endpointIds.has(binding.targetId)) throw new Error(`Explicit binding ${binding.id} has an invalid Workspace/ModelEndpoint reference.`);
    } else if (binding.type === 'RUNTIME_MODEL') {
      if (!runtimeIds.has(binding.sourceId) || !database.modelEndpoints.some((endpoint) => endpoint.models.some((model) => binding.targetId === `model:${endpoint.id}:${encodeURIComponent(model)}`))) {
        throw new Error(`Explicit binding ${binding.id} has an invalid Runtime/Model reference.`);
      }
    } else {
      throw new Error(`Explicit binding ${binding.id} has an unsupported type.`);
    }
  }
  for (const task of database.tasks) {
    if (!workspaceIds.has(task.workspaceId) || !task.title || !isTimestamp(task.createdAt) || !isTimestamp(task.updatedAt) || !isMetadata(task.policy) || !isMetadata(task.metadata)) throw new Error(`Malformed Task: ${task.id}`);
    if (!CANONICAL_TASK_STATUSES.has(task.status)) throw new Error(`Task ${task.id} has an unsupported or unmigrated status.`);
    if (task.runtimeId && !runtimeIds.has(task.runtimeId)) throw new Error(`Task ${task.id} references unknown Runtime ${task.runtimeId}`);
    if (task.modelBindingId && !runtimeBindingIds.has(task.modelBindingId)) throw new Error(`Task ${task.id} references unknown RuntimeModelBinding ${task.modelBindingId}`);
  }
  for (const run of database.runs) {
    if (!taskIds.has(run.taskId) || !workspaceIds.has(run.workspaceId) || !isTimestamp(run.createdAt) || !isTimestamp(run.updatedAt) || !isMetadata(run.metadata)) throw new Error(`Malformed Run: ${run.id}`);
    const task = database.tasks.find((candidate) => candidate.id === run.taskId);
    if (!task || task.workspaceId !== run.workspaceId) throw new Error(`Run ${run.id} does not match its Task Workspace.`);
    if (!CANONICAL_RUN_STATUSES.has(run.status)) throw new Error(`Run ${run.id} has an unsupported or unmigrated status.`);
    if (run.runtimeId && !runtimeIds.has(run.runtimeId)) throw new Error(`Run ${run.id} references unknown Runtime ${run.runtimeId}`);
    if (run.modelBindingId && !runtimeBindingIds.has(run.modelBindingId)) throw new Error(`Run ${run.id} references unknown RuntimeModelBinding ${run.modelBindingId}`);
    if (['PREPARING', 'RUNNING', 'WAITING_APPROVAL', 'UNKNOWN', 'SUCCEEDED', 'FAILED', 'CANCELLED'].includes(run.status) && !isTimestamp(run.startedAt)) throw new Error(`Run ${run.id} is active or terminal without startedAt.`);
    if (['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(run.status) && !isTimestamp(run.endedAt)) throw new Error(`Terminal Run ${run.id} is missing endedAt.`);
  }
  for (const event of database.events) {
    if (!event.type || !isTimestamp(event.timestamp) || !isRecord(event.payload)) throw new Error(`Malformed Event: ${event.id}`);
    if (event.idempotencyKey) {
      if (eventKeys.has(event.idempotencyKey)) throw new Error(`Duplicate event idempotency key: ${event.idempotencyKey}`);
      eventKeys.add(event.idempotencyKey);
    }
  }
  if (!isRecord(database.taskMetadata) || !isRecord(database.runMetadata)) throw new Error('Malformed metadata caches.');
}

function migrateDatabase(source: CoreDatabaseDocument): CoreDatabaseDocument {
  const migrated = migrateToPreExecutionReliabilitySchema(
    migrateToOperationalFoundationSchema(
      migrateToPlatformFoundationSchema(
        migrateToUpdateOutcomeSchema(
          migrateToEndpointHealthSchema(
            migrateToRuntimeBindingsSchema(
              migrateToUpdateHistorySchema(
                migrateToResourceSchema(source),
              ),
            ),
          ),
        ),
      ),
    ),
  );
  validateCanonicalDatabase(migrated);
  return migrated;
}

function parseAndMigrate(filePath: string): CoreDatabaseDocument {
  const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
  if (!isDatabaseEnvelope(parsed)) throw new Error('Unsupported database envelope.');
  return migrateDatabase(parsed);
}

function appendRecoveryEvent(database: CoreDatabaseDocument, type: string, recoveredFromBackup: boolean): void {
  appendEventRecord(database, {
    source: 'rookiedsh',
    type,
    payload: { recoveredFromBackup },
    severity: 'WARNING',
    idempotencyKey: `${type}:${randomUUID()}`,
  }, randomUUID(), new Date().toISOString());
}

function recoverCorruptDatabase(filePath: string, reason: unknown): CoreDatabaseDocument {
  const timestamp = new Date().toISOString();
  const quarantinePath = quarantineDurableFile(filePath, timestamp);
  const backupPath = durableBackupPath(filePath);
  let recovered: CoreDatabaseDocument | null = null;
  if (existsSync(backupPath)) {
    try {
      recovered = parseAndMigrate(backupPath);
    } catch (backupError) {
      console.warn(`RookieDSH: last-known-good database backup is also invalid (${String(backupError)}).`);
    }
  }
  const next = recovered ?? createEmptyDatabase();
  appendRecoveryEvent(next, recovered ? 'database.recoveredFromBackup' : 'database.recoveredFresh', Boolean(recovered));
  // The corrupt primary has already been preserved. If this write fails, do not
  // change the in-memory cache and leave the quarantined forensic copy intact.
  writeDatabase(next);
  console.warn(`RookieDSH: invalid core database preserved at ${quarantinePath ?? 'an unavailable quarantine path'} (${String(reason)}).`);
  return next;
}

function loadDatabase(): CoreDatabaseDocument {
  if (cachedDatabase) return cachedDatabase;
  const filePath = databasePath();
  if (!existsSync(filePath)) {
    const created = createEmptyDatabase();
    writeDatabase(created);
    cachedDatabase = created;
    return cachedDatabase;
  }

  let migrated: CoreDatabaseDocument;
  let sourceVersion: number;
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!isDatabaseEnvelope(parsed)) throw new Error('Unsupported database envelope.');
    sourceVersion = parsed.schemaVersion;
    migrated = migrateDatabase(parsed);
  } catch (error) {
    const recovered = recoverCorruptDatabase(filePath, error);
    cachedDatabase = recovered;
    return cachedDatabase;
  }
  if (sourceVersion !== PRE_EXECUTION_RELIABILITY_SCHEMA_VERSION) writeDatabase(migrated);
  cachedDatabase = migrated;
  return cachedDatabase;
}

export function readDatabase(): CoreDatabaseDocument {
  return cloneDatabase(loadDatabase());
}

export function updateDatabase(mutator: (database: CoreDatabaseDocument) => void): CoreDatabaseDocument {
  const next = cloneDatabase(loadDatabase());
  mutator(next);
  validateCanonicalDatabase(next);
  // Deliberately write before assigning cachedDatabase: a failed durable write
  // leaves both memory and caller-visible state unchanged.
  writeDatabase(next);
  cachedDatabase = next;
  return cloneDatabase(next);
}

export function getDatabaseFilePath(): string {
  return databasePath();
}

/** Test-only hook; never exposed over IPC. */
export function __setDatabaseWriterForTests(writer?: (filePath: string, contents: string) => void): void {
  databaseWriter = writer ?? writeDurableTextWithBackup;
  cachedDatabase = null;
}

/** Test-only hook for isolated migration/recovery fixtures. */
export function __resetDatabaseForTests(): void {
  databaseWriter = writeDurableTextWithBackup;
  cachedDatabase = null;
}
