import { useState } from 'react';
import type { CoreEvent, ExecutionPreflightResult, Run, RuntimeModelBinding, Task, TaskPriority, TaskStatus } from '@shared/types';
import type { PlatformResource, PlatformWorkspaceView } from '@shared/types';
import { t } from '../../../i18n';

interface TasksViewProps {
  tasks: Task[];
  workspaces: PlatformWorkspaceView[];
  resources: PlatformResource[];
  runs: Run[];
  events: CoreEvent[];
  modelBindings: RuntimeModelBinding[];
  executionPreflights: Record<string, ExecutionPreflightResult>;
  startingTaskId: string | null;
  onStartRun: (taskId: string) => void;
  onCancelRun: (runId: string) => void;
  onOpenWorkspace: () => void;
  onRefresh: () => void;
}

// PENDING remains accepted only for legacy persisted input and is normalized to READY in Main.
const TASK_STATUSES: TaskStatus[] = ['DRAFT', 'READY', 'RUNNING', 'WAITING', 'COMPLETED', 'FAILED', 'CANCELLED'];
const TASK_PRIORITIES: TaskPriority[] = ['LOW', 'NORMAL', 'HIGH', 'URGENT'];

export default function TasksView({ tasks, workspaces, resources, runs, events, modelBindings, executionPreflights, startingTaskId, onStartRun, onCancelRun, onOpenWorkspace, onRefresh }: TasksViewProps) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [workspaceId, setWorkspaceId] = useState('');
  const [runtimeId, setRuntimeId] = useState('');
  const [modelBindingId, setModelBindingId] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('NORMAL');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const runtimeResources = resources.filter((resource) => resource.type === 'RUNTIME');
  const selectedTask = tasks.find((task) => task.id === selectedId) ?? null;

  async function create() {
    if (!workspaceId) {
      setError(t('tasks.workspaceRequired'));
      return;
    }
    setBusy(true); setError(null);
    try {
      await window.rookiedsh?.platform.tasks.create({
        workspaceId,
        title,
        description,
        priority,
        policy: {},
        metadata: {},
        runtimeId: runtimeId || null,
        modelBindingId: modelBindingId || null,
      });
      setTitle(''); setDescription(''); setPriority('NORMAL'); setRuntimeId(''); setModelBindingId('');
      onRefresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  }

  async function updateStatus(id: string, status: TaskStatus) {
    setBusy(true); setError(null);
    try {
      await window.rookiedsh?.platform.tasks.update(id, { status });
      onRefresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  }

  return (
    <div className="control-center-view-stack">
      <article className="control-card">
        <div className="card-kicker">{t('tasks.eyebrow')}</div>
        <h2>{t('tasks.title')}</h2>
        <p className="muted-text">{t('tasks.lifecycleOnly')}</p>
        <div className="task-create-form">
          <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder={t('tasks.titleInput')} />
          <textarea value={description} onChange={(event) => setDescription(event.target.value)} placeholder={t('tasks.description')} />
          {workspaces.length > 0 ? (
            <select value={workspaceId} onChange={(event) => setWorkspaceId(event.target.value)} aria-label={t('tasks.workspace')}>
              <option value="">{t('tasks.selectWorkspace')}</option>
              {workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
            </select>
          ) : (
            <div className="task-workspace-empty">
              <p className="muted-text">{t('tasks.noWorkspaces')}</p>
              <button type="button" className="secondary-button" onClick={onOpenWorkspace}>{t('tasks.openWorkspace')}</button>
            </div>
          )}
          <div className="task-context-grid">
            <select value={runtimeId} onChange={(event) => setRuntimeId(event.target.value)} aria-label={t('tasks.runtime')}>
              <option value="">{t('tasks.selectRuntime')}</option>
              {runtimeResources.map((resource) => <option key={resource.id} value={resource.id}>{resource.name}</option>)}
            </select>
            <select value={modelBindingId} onChange={(event) => setModelBindingId(event.target.value)} aria-label={t('tasks.model')}>
              <option value="">{t('tasks.selectModel')}</option>
              {modelBindings.map((binding) => <option key={binding.id} value={binding.id}>{binding.nativeProviderId} · {binding.modelId}</option>)}
            </select>
          </div>
          <select value={priority} onChange={(event) => setPriority(event.target.value as TaskPriority)} aria-label={t('tasks.priority')}>
            {TASK_PRIORITIES.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
          <button type="button" onClick={() => void create()} disabled={busy || !title.trim() || workspaces.length === 0}>{t('tasks.create')}</button>
        </div>
        {error && <div className="inline-error">{error}</div>}
      </article>

      <article className="control-card">
        <div className="card-heading"><h2>{t('tasks.listTitle')}</h2><button type="button" className="secondary-button" onClick={onRefresh}>{t('common.refresh')}</button></div>
        {tasks.length === 0 && <p className="muted-text">{t('tasks.empty')}</p>}
        <div className="entity-list">
          {tasks.map((task) => {
            const workspace = workspaces.find((candidate) => candidate.id === task.workspaceId);
            const taskRuns = runs.filter((run) => run.taskId === task.id);
            const preflight = executionPreflights[task.id];
            return (
              <div className="entity-row task-row" key={task.id}>
                <button type="button" className="task-select-button" onClick={() => setSelectedId(selectedTask?.id === task.id ? null : task.id)}>
                  <strong>{task.title}</strong>
                  <span><em>{t('tasks.workspace')}</em>{workspace?.name ?? task.workspaceId}</span>
                  <span><em>{t('tasks.status')}</em>{task.status}</span>
                  <span><em>{t('tasks.priority')}</em>{task.priority}</span>
                  <span><em>{t('tasks.runs')}</em>{taskRuns.length}</span>
                </button>
                <select value={task.status} onChange={(event) => void updateStatus(task.id, event.target.value as TaskStatus)} disabled={busy} aria-label={t('tasks.status')}>
                  {TASK_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
                </select>
                {task.status === 'READY' && preflight?.ok && (
                  <button type="button" className="secondary-button" onClick={() => onStartRun(task.id)} disabled={startingTaskId !== null}>
                    {startingTaskId === task.id ? t('tasks.startingRun') : t('tasks.startRun')}
                  </button>
                )}
                {task.status === 'READY' && preflight && !preflight.ok && <span className="muted-text">{preflight.reason ?? t('tasks.preflightUnavailable')}</span>}
              </div>
            );
          })}
        </div>
      </article>

      {selectedTask && (
        <article className="control-card task-detail-card">
          <div className="card-kicker">{t('tasks.detail')}</div>
          <h2>{selectedTask.title}</h2>
          <div className="config-list">
            <Detail label={t('tasks.description')} value={selectedTask.description || t('common.notAvailable')} />
            <Detail label={t('tasks.workspace')} value={workspaces.find((workspace) => workspace.id === selectedTask.workspaceId)?.name ?? selectedTask.workspaceId} />
            <Detail label={t('tasks.runtime')} value={selectedTask.runtimeId ?? t('common.notAvailable')} />
            <Detail label={t('tasks.model')} value={selectedTask.modelBindingId ?? t('common.notAvailable')} />
            <Detail label={t('tasks.status')} value={selectedTask.status} />
            <Detail label={t('tasks.runs')} value={String(runs.filter((run) => run.taskId === selectedTask.id).length)} />
          </div>
          <div className="core-latest-event">
            <span>{t('tasks.recentEvents')}</span>
            {events.filter((event) => event.entityId === selectedTask.id).slice(0, 5).map((event) => <strong key={event.id}>{event.type}</strong>)}
          </div>
        </article>
      )}

      {selectedTask && runs.filter((run) => run.taskId === selectedTask.id).slice(-1).map((run) => (
        <RunDetail key={run.id} run={run} events={events.filter((event) => event.entityId === run.id)} onCancel={onCancelRun} />
      ))}
    </div>
  );
}

function RunDetail({ run, events, onCancel }: { run: Run; events: CoreEvent[]; onCancel: (runId: string) => void }) {
  const active = ['CREATED', 'PREPARING', 'RUNNING', 'WAITING_APPROVAL', 'UNKNOWN'].includes(run.status);
  const started = run.startedAt ? Date.parse(run.startedAt) : Date.parse(run.createdAt);
  const ended = run.endedAt ? Date.parse(run.endedAt) : Date.now();
  return (
    <article className="control-card task-detail-card">
      <div className="card-kicker">{t('tasks.runDetail')}</div>
      <h2>{run.status}</h2>
      <div className="config-list">
        <Detail label={t('tasks.runtime')} value={run.runtimeId ?? t('common.notAvailable')} />
        <Detail label={t('tasks.attempt')} value="1" />
        <Detail label={t('tasks.elapsed')} value={`${Math.max(0, Math.round((ended - started) / 1000))}s`} />
        <Detail label={t('tasks.nativeThread')} value={run.nativeThreadId ?? t('common.notAvailable')} />
        <Detail label={t('tasks.projection')} value={run.status === 'UNKNOWN' ? t('tasks.degraded') : t('tasks.healthy')} />
        <Detail label={t('tasks.result')} value={run.resultSummary ?? run.error ?? t('common.notAvailable')} />
      </div>
      {active && run.runtimeId === 'codex' && <button type="button" className="secondary-button" onClick={() => onCancel(run.id)}>{t('tasks.cancelRun')}</button>}
      <div className="core-latest-event">
        <span>{t('tasks.recentEvents')}</span>
        {events.slice(0, 10).map((event) => <strong key={event.id}>{event.type}</strong>)}
      </div>
    </article>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return <div className="config-value"><span>{label}</span><strong>{value}</strong></div>;
}
