export type RuntimeOperation =
  | 'START'
  | 'STOP'
  | 'RESTART'
  | 'UPDATE'
  | 'EXECUTION_DISPATCH'
  | 'APP_QUIT';

export type RuntimeOperationConflictCode = 'RUNTIME_BUSY' | 'APP_QUIT_IN_PROGRESS';

export interface RuntimeOperationConflict {
  code: RuntimeOperationConflictCode;
  requested: RuntimeOperation;
  active: RuntimeOperation | null;
  message: string;
}
