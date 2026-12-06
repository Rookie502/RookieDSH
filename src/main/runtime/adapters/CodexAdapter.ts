import type { DshCapabilitySet } from '@shared/runtimeBindingTypes';
import type { RuntimeInfo } from '@shared/types';
import { CodexExecutionPort } from '../codex/CodexExecutionPort';
import { resolveCodexInstallation } from '../codex/CodexAppServerClient';
import type { RuntimeExecutionPort } from '../execution/RuntimeExecutionPort';
import { RuntimeAdapter, type RuntimeDescription } from './RuntimeAdapter';

const EMPTY_PROVIDER_CAPABILITIES: DshCapabilitySet = {
  providerRead: false,
  providerWrite: false,
  credentialRead: false,
  credentialWrite: false,
  modelDiscovery: false,
  defaultModelSelection: false,
  acp: 'unknown',
  compatibilityWarning: 'Codex is exposed through the app-server execution lane; DSH provider capabilities do not apply.',
  dshVersion: null,
  probedAt: null,
};

export class CodexAdapter implements RuntimeAdapter {
  constructor(private readonly port = new CodexExecutionPort()) {}

  async describe(): Promise<RuntimeDescription> {
    return { id: 'codex', name: 'Codex', type: 'codex', capabilities: await this.getCapabilities() };
  }

  async detect(): Promise<boolean> {
    return Boolean(await resolveCodexInstallation());
  }

  getStatus(): RuntimeInfo {
    return this.port.getStatus();
  }

  async getVersion(): Promise<string | null> {
    const installation = await resolveCodexInstallation();
    return installation?.version ?? null;
  }

  async getCapabilities(): Promise<DshCapabilitySet> {
    return { ...EMPTY_PROVIDER_CAPABILITIES, dshVersion: await this.getVersion(), probedAt: new Date().toISOString() };
  }

  async start(): Promise<void> { await this.port.start(); }
  async stop(): Promise<void> { await this.port.stop(); }
  async restart(): Promise<void> { await this.stop(); await this.start(); }
  getExecutionPort(): RuntimeExecutionPort { return this.port; }
}
