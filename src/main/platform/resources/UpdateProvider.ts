/** Platform-level update contract. Concrete providers remain responsible for their native installer. */
export interface UpdateProvider<Check = unknown, Backup = unknown, Verified = unknown> {
  check(): Promise<Check>;
  download(target: string): Promise<Backup>;
  install(target: string): Promise<void>;
  verify(target: string): Promise<Verified>;
  rollback(backup: Backup): Promise<void>;
}

/** Reserved interface for a future RookieDSH self-update provider. */
export interface RookieDshUpdateProvider extends UpdateProvider {}
