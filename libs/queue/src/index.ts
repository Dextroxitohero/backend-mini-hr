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
export { QueueModule } from './queue.module';
export type { QueueModuleOptions } from './queue.module';
