export interface PlatformPolicy {
  credentials: 'PROVIDER_OWNED';
  automaticProviderOverwrite: false;
  deleteWorkspaceDirectory: false;
  browserViewDomAutomation: false;
}

export const PLATFORM_POLICY: PlatformPolicy = Object.freeze({
  credentials: 'PROVIDER_OWNED',
  automaticProviderOverwrite: false,
  deleteWorkspaceDirectory: false,
  browserViewDomAutomation: false,
});
