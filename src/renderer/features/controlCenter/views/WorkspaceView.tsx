import { useState } from 'react';
import type { PlatformResource, PlatformWorkspaceView } from '@shared/types';
import { t } from '../../../i18n';

interface WorkspaceViewProps {
  workspaces: PlatformWorkspaceView[];
  resources: PlatformResource[];
  onRefresh: () => void;
}

export default function WorkspaceView({ workspaces, resources, onRefresh }: WorkspaceViewProps) {
  const [name, setName] = useState('RookieDSH');
  const [path, setPath] = useState('');
  const [metadata, setMetadata] = useState('{}');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [editingPath, setEditingPath] = useState('');
  const [editingMetadata, setEditingMetadata] = useState('{}');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const runtimeResources = resources.filter((resource) => resource.type === 'RUNTIME');
  const modelResources = resources.filter((resource) => resource.type === 'MODEL_ENDPOINT');

  async function create() {
    setBusy(true); setError(null);
    try {
      const parsedMetadata = JSON.parse(metadata) as Record<string, string | number | boolean | null>;
      await window.rookiedsh?.platform.workspace.create({ name, path, metadata: parsedMetadata });
      setName('RookieDSH'); setPath(''); setMetadata('{}'); onRefresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }

  function beginEdit(workspace: PlatformWorkspaceView) {
    setEditingId(workspace.id); setEditingName(workspace.name); setEditingPath(workspace.path);
    setEditingMetadata(JSON.stringify(workspace.metadata, null, 2));
  }

  async function saveEdit() {
    if (!editingId) return;
    setBusy(true); setError(null);
    try {
      const parsedMetadata = JSON.parse(editingMetadata) as Record<string, string | number | boolean | null>;
      await window.rookiedsh?.platform.workspace.update(editingId, { name: editingName, path: editingPath, metadata: parsedMetadata });
      setEditingId(null); onRefresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }

  async function bind(workspaceId: string, type: 'WORKSPACE_RUNTIME' | 'WORKSPACE_MODEL', targetId: string) {
    if (!targetId) return;
    setBusy(true); setError(null);
    try {
      await window.rookiedsh?.platform.workspace.bind(workspaceId, { sourceId: workspaceId, targetId, type });
      onRefresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }

  async function remove(id: string) {
    setBusy(true); setError(null);
    try {
      const result = await window.rookiedsh?.platform.workspace.deleteMetadata(id);
      if (result?.outcome === 'REJECTED') setError(result.conflict?.message ?? t('common.notAvailable'));
      else if (result?.outcome === 'DELETED') onRefresh();
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }

  return (
    <div className="control-center-view-stack">
      <article className="control-card">
        <div className="card-kicker">{t('workspace.eyebrow')}</div><h2>{t('workspace.title')}</h2>
        <div className="workspace-create-form">
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder={t('workspace.name')} />
          <input value={path} onChange={(event) => setPath(event.target.value)} placeholder={t('workspace.path')} />
          <textarea value={metadata} onChange={(event) => setMetadata(event.target.value)} aria-label={t('workspace.metadata')} />
          <button type="button" onClick={() => void create()} disabled={busy}>{t('workspace.create')}</button>
        </div>
        {error && <div className="inline-error">{error}</div>}
      </article>
      <article className="control-card">
        <div className="card-heading"><h2>{t('workspace.listTitle')}</h2><button type="button" className="secondary-button" onClick={onRefresh}>{t('common.refresh')}</button></div>
        {workspaces.length === 0 && <p className="muted-text">{t('workspace.empty')}</p>}
        <div className="entity-list">
          {workspaces.map((workspace) => (
            <div className="entity-row workspace-row" key={workspace.id}>
              {editingId === workspace.id ? (
                <div className="workspace-edit-form">
                  <input value={editingName} onChange={(event) => setEditingName(event.target.value)} />
                  <input value={editingPath} onChange={(event) => setEditingPath(event.target.value)} />
                  <textarea value={editingMetadata} onChange={(event) => setEditingMetadata(event.target.value)} />
                  <div className="card-actions"><button type="button" onClick={() => void saveEdit()} disabled={busy}>{t('common.save')}</button><button type="button" className="secondary-button" onClick={() => setEditingId(null)}>{t('common.cancel')}</button></div>
                </div>
              ) : (
                <>
                  <strong>{workspace.name}</strong>
                  <span><em>{t('workspace.path')}</em>{workspace.path}</span>
                  <span><em>{t('workspace.runtime')}</em>{workspace.runtimeName ?? t('common.notAvailable')}</span>
                  <span><em>{t('workspace.models')}</em>{workspace.modelNames.length ? workspace.modelNames.join(', ') : t('common.notAvailable')}</span>
                  <span><em>{t('workspace.tasks')}</em>{workspace.taskCount} ({workspace.activeTaskCount} {t('workspace.active')})</span>
                  <span><em>{t('workspace.runs')}</em>{workspace.runCount}</span>
                  <span><em>{t('workspace.recentEvents')}</em>{workspace.recentEvents.length ? workspace.recentEvents.map((event) => event.type).join(', ') : t('overview.noEvents')}</span>
                  <span><em>{t('workspace.recentRuns')}</em>{workspace.recentRunCount}</span>
                  <div className="workspace-binding-controls">
                    <select defaultValue={workspace.runtimeId ?? ''} onChange={(event) => void bind(workspace.id, 'WORKSPACE_RUNTIME', event.target.value)} disabled={busy} aria-label={t('workspace.bindRuntime')}>
                      <option value="">{t('workspace.bindRuntime')}</option>{runtimeResources.map((resource) => <option key={resource.id} value={resource.id}>{resource.name}</option>)}
                    </select>
                    <select defaultValue={workspace.modelEndpointId ?? ''} onChange={(event) => void bind(workspace.id, 'WORKSPACE_MODEL', event.target.value)} disabled={busy} aria-label={t('workspace.bindModel')}>
                      <option value="">{t('workspace.bindModel')}</option>{modelResources.map((resource) => <option key={resource.id} value={resource.id}>{resource.name}</option>)}
                    </select>
                  </div>
                  <div className="card-actions"><button type="button" className="secondary-button" onClick={() => beginEdit(workspace)}>{t('common.edit')}</button><button type="button" className="secondary-button" onClick={() => void remove(workspace.id)} disabled={busy}>{t('common.remove')}</button></div>
                </>
              )}
            </div>
          ))}
        </div>
      </article>
    </div>
  );
}
