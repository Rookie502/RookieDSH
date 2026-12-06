import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

export interface DurableFileOperations {
  platform: NodeJS.Platform;
  existsSync: typeof existsSync;
  mkdirSync: typeof mkdirSync;
  openSync: typeof openSync;
  writeFileSync: typeof writeFileSync;
  fsyncSync: typeof fsyncSync;
  closeSync: typeof closeSync;
  renameSync: typeof renameSync;
  copyFileSync: typeof copyFileSync;
  unlinkSync: typeof unlinkSync;
}

export const NODE_DURABLE_FILE_OPERATIONS: DurableFileOperations = {
  platform: process.platform,
  existsSync,
  mkdirSync,
  openSync,
  writeFileSync,
  fsyncSync,
  closeSync,
  renameSync,
  copyFileSync,
  unlinkSync,
};

function tempPath(filePath: string): string {
  return `${filePath}.tmp-${process.pid}-${Date.now()}`;
}

function backupPath(filePath: string): string {
  return `${filePath}.bak`;
}

function writeAndFlush(filePath: string, contents: string, operations: DurableFileOperations): void {
  const descriptor = operations.openSync(filePath, 'w');
  try {
    operations.writeFileSync(descriptor, contents, 'utf8');
    operations.fsyncSync(descriptor);
  } finally {
    operations.closeSync(descriptor);
  }
}

function isOptionalDirectorySyncError(error: unknown, platform: NodeJS.Platform): boolean {
  if (!error || typeof error !== 'object' || !('code' in error)) return false;
  const code = (error as { code?: unknown }).code;
  if (code === 'ENOTSUP' || code === 'EINVAL') return true;
  return platform === 'win32' && code === 'EPERM';
}

/**
 * Attempts to flush parent-directory metadata after replacement. Directory
 * fsync is an optional durability enhancement: Windows may reject it even
 * after the file itself has been safely written. Other errors remain fatal.
 */
export function syncDirectoryBestEffort(
  directory: string,
  operations: DurableFileOperations = NODE_DURABLE_FILE_OPERATIONS,
): boolean {
  let descriptor: number | undefined;
  try {
    descriptor = operations.openSync(directory, 'r');
    operations.fsyncSync(descriptor);
    return true;
  } catch (error) {
    if (isOptionalDirectorySyncError(error, operations.platform)) return false;
    throw error;
  } finally {
    if (descriptor !== undefined) operations.closeSync(descriptor);
  }
}

/**
 * Writes a JSON document to a same-directory temp file, retains the previous
 * canonical document as `.bak`, then replaces the canonical file. The caller
 * must update in-memory state only after this returns successfully.
 */
export function writeDurableTextWithBackup(
  filePath: string,
  contents: string,
  operations: DurableFileOperations = NODE_DURABLE_FILE_OPERATIONS,
): void {
  const directory = path.dirname(filePath);
  operations.mkdirSync(directory, { recursive: true });
  const temporary = tempPath(filePath);
  try {
    writeAndFlush(temporary, contents, operations);
    if (operations.existsSync(filePath)) {
      const backupTemporary = tempPath(backupPath(filePath));
      try {
        operations.copyFileSync(filePath, backupTemporary);
        // A read-only Windows handle rejects fsync with EPERM. Reopen the
        // copied backup read/write so this remains a real file flush rather
        // than being mistaken for optional directory durability.
        const descriptor = operations.openSync(backupTemporary, 'r+');
        try {
          operations.fsyncSync(descriptor);
        } finally {
          operations.closeSync(descriptor);
        }
        operations.renameSync(backupTemporary, backupPath(filePath));
      } finally {
        if (operations.existsSync(backupTemporary)) {
          try { operations.unlinkSync(backupTemporary); } catch { /* best effort temp cleanup */ }
        }
      }
    }
    operations.renameSync(temporary, filePath);
    syncDirectoryBestEffort(directory, operations);
  } finally {
    if (operations.existsSync(temporary)) {
      try { operations.unlinkSync(temporary); } catch { /* best effort temp cleanup */ }
    }
  }
}

/** Preserve a damaged primary document before any recovery path creates a replacement. */
export function quarantineDurableFile(
  filePath: string,
  timestamp: string,
  operations: DurableFileOperations = NODE_DURABLE_FILE_OPERATIONS,
): string | null {
  if (!operations.existsSync(filePath)) return null;
  const quarantinePath = `${filePath}.corrupt-${timestamp.replace(/[:.]/g, '-')}`;
  try {
    operations.renameSync(filePath, quarantinePath);
    return quarantinePath;
  } catch {
    // If a Windows handle prevents rename, retain a copied forensic version
    // before allowing a new canonical file to be written.
    operations.copyFileSync(filePath, quarantinePath);
    return quarantinePath;
  }
}

export function durableBackupPath(filePath: string): string {
  return backupPath(filePath);
}
