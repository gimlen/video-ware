export class LocalTtsEngineError extends Error {
  constructor(
    message: string,
    readonly statusCode?: number,
    readonly retryable = false,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'LocalTtsEngineError';
  }
}