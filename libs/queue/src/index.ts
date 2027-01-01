// Colas Redis + BullMQ con reintentos, backoff y DLQ (BE-01-010).
export {
  DEFAULT_ATTEMPTS,
  DEFAULT_BACKOFF_DELAY_MS,
  DEFAULT_JOB_OPTIONS,
  assertQueueName,
  deadLetterQueueName,
  exponentialRetryDelays,
} from './job-policy';
export { redisOptionsFromUrl } from './redis-options';
export {
  DEFAULT_RECONCILE_MAX_JOBS,
  DEFAULT_RECONCILE_PAGE_SIZE,
  DeadLetterQueue,
  MAX_FAILED_REASON_LENGTH,
  buildDeadLetter,
  deadLetterJobId,
  isFinalFailure,
  replayJobId,
} from './dead-letter';
export type {
  DeadLetterOutcome,
  DeadLetterPayload,
  DeadLetterQueueOptions,
  DeadLetterSourceQueue,
  FailedJobSource,
  MoveToDeadLetterOptions,
  OlderReconcileResult,
  ReconcileCursor,
  ReconcileOptions,
  ReconcileReport,
} from './dead-letter';
export {
  DeadLetterProcessor,
  InjectDeadLetterQueue,
} from './dead-letter-processor';
export type { FailedEventOutcome } from './dead-letter-processor';
export { QueueDeadLetterReconciler } from './dead-letter-reconciler';
export type {
  DeadLetterReconciler,
  ReconcileCursorStore,
} from './dead-letter-reconciler';
export {
  DEAD_LETTER_RECONCILE_QUEUE,
  DEFAULT_RECONCILE_INTERVAL_MS,
  DeadLetterReconcileModule,
  DeadLetterReconcileScheduler,
  resolveReconcileSchedule,
} from './dead-letter-scheduler';
export type { ReconcileScheduleOptions } from './dead-letter-scheduler';
export { REDACTED, redactSecrets, sanitizeError } from './sanitize';
export type { SanitizedError } from './sanitize';
export {
  JOB_ENVELOPE_VERSION,
  JobProducer,
  captureJobContext,
  contextOfJob,
  generatedRequestId,
  isJobEnvelope,
  restoreJobContext,
  runInJobContext,
  wrapJobData,
} from './job-context';
export type {
  ContextJob,
  JobContext,
  JobContextDeps,
  JobEnvelope,
  RequestIdIssue,
  RestoredJob,
} from './job-context';
export {
  ContextualProcessor,
  sanitizeErrorMessage,
} from './contextual-processor';
export { QueueModule } from './queue.module';
export type { QueueModuleOptions, QueueRegistration } from './queue.module';
