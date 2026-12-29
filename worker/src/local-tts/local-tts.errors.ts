export class LocalTtsEngineError extends Error {
  constructor(
    message: string,
    readonly statusCode?: number,
    readonly retryable = false,
    options?: ErrorOptions,
    readonly outcomeUnknown = false
  ) {
    super(message, options);
    this.name = 'LocalTtsEngineError';
  }
}
