import type { AndroidTvResultCode } from './androidTvTypes.js';

export class AndroidTvError extends Error {
  code: AndroidTvResultCode;
  status: number;

  constructor(code: AndroidTvResultCode, message: string, status = 400) {
    super(message);
    this.name = 'AndroidTvError';
    this.code = code;
    this.status = status;
  }
}

export function isAndroidTvError(err: unknown): err is AndroidTvError {
  return err instanceof AndroidTvError;
}
