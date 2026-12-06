import { DeepSeekHarnessUpdater } from '../../updates/providers/DeepSeekHarnessUpdater';
import type { InstallBackup, DeepSeekHarnessInstallation } from '../../updates/providers/InstallProvider';
import type { RuntimeUpdateCheck } from '@shared/updateTypes';
import type { UpdateProvider } from './UpdateProvider';

/** Platform adapter over the existing controlled DeepSeek Harness updater. */
export class DeepSeekHarnessUpdateProvider implements UpdateProvider<RuntimeUpdateCheck, InstallBackup, { version: string; installation: DeepSeekHarnessInstallation }> {
  constructor(private readonly updater = new DeepSeekHarnessUpdater()) {}

  check(): Promise<RuntimeUpdateCheck> {
    return this.updater.check();
  }

  async download(target: string): Promise<InstallBackup> {
    const check = await this.updater.check();
    if (!check.installedVersion) throw new Error('Cannot back up DeepSeek Harness without an installed version.');
    return this.updater.backup(check.installedVersion);
  }

  install(target: string): Promise<void> {
    return this.updater.update(target);
  }

  verify(target: string): Promise<{ version: string; installation: DeepSeekHarnessInstallation }> {
    return this.updater.verify(target);
  }

  rollback(backup: InstallBackup): Promise<void> {
    return this.updater.rollback(backup);
  }
}
