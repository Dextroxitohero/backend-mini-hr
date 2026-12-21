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
  DeadLetterQueue,
  MAX_FAILED_REASON_LENGTH,
  buildDeadLetter,
  deadLetterJobId,
  isFinalFailure,
} from './dead-letter';
export type { DeadLetterPayload } from './dead-letter';
export {
  JOB_ENVELOPE_VERSION,
  JobProducer,
  captureJobContext,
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
export type { QueueModuleOptions } from './queue.module';
