import { spawn } from 'node:child_process';

export type ProcessResult = {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
};

export type ProcessRunner = {
  run(
    executable: string,
    args: readonly string[],
    options?: { timeoutMs?: number; maxOutputBytes?: number }
  ): Promise<ProcessResult>;
};

const DEFAULT_MAX_OUTPUT = 256 * 1024;

function appendCapped(buf: string, chunk: string, max: number): string {
  if (buf.length >= max) return buf;
  const room = max - buf.length;
  return buf + chunk.slice(0, room);
}

/** Safe process runner: never uses a shell. */
export function createProcessRunner(): ProcessRunner {
  return {
    run(executable, args, options = {}) {
      const timeoutMs = options.timeoutMs ?? 10_000;
      const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT;
      const started = Date.now();

      return new Promise((resolve) => {
        let stdout = '';
        let stderr = '';
        let timedOut = false;
        let settled = false;

        const child = spawn(executable, [...args], {
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
        });

        const finish = (exitCode: number | null) => {
          if (settled) return;
          settled = true;
          resolve({
            exitCode,
            stdout,
            stderr,
            timedOut,
            durationMs: Date.now() - started,
          });
        };

        const timer = setTimeout(() => {
          timedOut = true;
          child.kill('SIGKILL');
        }, timeoutMs);

        child.stdout?.on('data', (chunk: Buffer) => {
          stdout = appendCapped(stdout, chunk.toString('utf8'), maxOutputBytes);
        });
        child.stderr?.on('data', (chunk: Buffer) => {
          stderr = appendCapped(stderr, chunk.toString('utf8'), maxOutputBytes);
        });

        child.on('error', (err) => {
          clearTimeout(timer);
          stderr = appendCapped(stderr, err.message, maxOutputBytes);
          finish(null);
        });

        child.on('close', (code) => {
          clearTimeout(timer);
          finish(code);
        });
      });
    },
  };
}
