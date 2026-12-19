import type { RokuResultCode } from './rokuTypes.js';

export class RokuError extends Error {
  code: RokuResultCode;
  status: number;

  constructor(code: RokuResultCode, message: string, status = 502) {
    super(message);
    this.name = 'RokuError';
    this.code = code;
    this.status = status;
  }
}

export function isRokuError(err: unknown): err is RokuError {
  return err instanceof RokuError;
}
