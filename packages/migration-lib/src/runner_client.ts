import { type ChildProcess, spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';

import {
  type MethodName,
  type Params,
  ProtocolError,
  type ProtocolVersion,
  RESPONSE_FD,
  type Response,
  type Result,
  encodeRequest,
  parseParams,
  parseResponse,
  parseResult,
} from './protocol.js';

export interface RunnerSpawnArgs {
  command: string[];
  cwd: string;
  env: Record<string, string>;
  logFile: string;
  label: string;
}

export class RunnerCallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RunnerCallError';
  }
}

type Pending = { method: MethodName; resolve: (response: Response) => void; reject: (err: Error) => void };
type Exit = { code: number | null; signal: NodeJS.Signals | null };

export class RunnerClient {
  private nextId = 1;
  private pending?: Pending;
  private failure?: Error;

  private constructor(
    private readonly child: ChildProcess,
    private readonly args: RunnerSpawnArgs,
    private readonly version: ProtocolVersion,
    private readonly exited: Promise<Exit>,
  ) {
    void this.exited.then(({ code, signal }) =>
      this.fail(new RunnerCallError(`${this.where()} exited with code ${code} and signal ${signal}`)),
    );
    child.stdin!.on('error', err =>
      this.fail(new RunnerCallError(`${this.where()}: could not write to the runner: ${err.message}`)),
    );
    const responses = createInterface({ input: child.stdio[RESPONSE_FD] as Readable, crlfDelay: Infinity });
    responses.on('line', line => this.onLine(line));
  }

  static async spawn(args: RunnerSpawnArgs, protocol: ProtocolVersion): Promise<RunnerClient> {
    const log = createWriteStream(args.logFile, { flags: 'a' });
    await new Promise<void>((resolve, reject) => log.once('open', () => resolve()).once('error', reject));
    const [program, ...programArgs] = args.command;
    const child = spawn(program!, programArgs, {
      cwd: args.cwd,
      env: args.env,
      stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
    });
    child.stdout!.pipe(log, { end: false });
    child.stderr!.pipe(log, { end: false });
    const exited = new Promise<Exit>(resolve =>
      child.once('close', (code, signal) => log.end(() => resolve({ code, signal }))),
    );
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', err => reject(new RunnerCallError(`Could not start runner ${args.label}: ${err.message}`)));
    });
    return new RunnerClient(child, args, protocol, exited);
  }

  async call<M extends MethodName>(
    method: M,
    params: Params<M>,
    { timeoutMs }: { timeoutMs: number },
  ): Promise<Result<M>> {
    if (this.failure) {
      throw this.failure;
    }
    if (this.pending) {
      throw new RunnerCallError(`${this.where()}: ${method} was called while ${this.pending.method} is running`);
    }
    const id = this.nextId++;
    const line = encodeRequest(this.version, id, method, parseParams(this.version, method, params));
    const response = await new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => {
        const err = new RunnerCallError(`${this.where()}: ${method} did not complete within ${timeoutMs} ms`);
        this.fail(err);
        this.child.kill('SIGKILL');
      }, timeoutMs);
      this.pending = {
        method,
        resolve: r => {
          clearTimeout(timer);
          resolve(r);
        },
        reject: err => {
          clearTimeout(timer);
          reject(err);
        },
      };
      this.child.stdin!.write(`${line}\n`);
    });
    if (response.id !== id) {
      const err = new ProtocolError(`${this.where()}: expected response ${id} to ${method}, got ${response.id}`);
      this.fail(err);
      throw err;
    }
    if (response.protocol !== this.version) {
      const err = new ProtocolError(
        `${this.where()}: expected the response to ${method} in protocol ${this.version}, got ${response.protocol}`,
      );
      this.fail(err);
      throw err;
    }
    if (!response.ok) {
      throw new RunnerCallError(`${this.where()}: ${method} failed in the runner: ${response.error.message}`);
    }
    try {
      return parseResult(this.version, method, response.result);
    } catch (err) {
      this.fail(err as Error);
      throw err;
    }
  }

  async shutdown({ timeoutMs }: { timeoutMs: number }): Promise<void> {
    if (this.failure) {
      throw this.failure;
    }
    await this.call('shutdown', {}, { timeoutMs });
    const timer = setTimeout(() => this.child.kill('SIGKILL'), timeoutMs);
    const { code, signal } = await this.exited;
    clearTimeout(timer);
    if (code !== 0) {
      throw new RunnerCallError(`${this.where()} did not exit cleanly after shutdown: code ${code}, signal ${signal}`);
    }
  }

  async kill(): Promise<void> {
    if (this.child.exitCode === null && this.child.signalCode === null) {
      this.child.kill('SIGKILL');
    }
    await this.exited;
  }

  private where(): string {
    return `Runner ${this.args.label} (log: ${this.args.logFile})`;
  }

  private onLine(line: string): void {
    let response: Response;
    try {
      response = parseResponse(line);
    } catch (err) {
      this.fail(new ProtocolError(`${this.where()}: ${(err as Error).message}`));
      this.child.kill('SIGKILL');
      return;
    }
    const pending = this.pending;
    if (!pending) {
      this.fail(new ProtocolError(`${this.where()} sent response ${response.id} with no request in flight`));
      this.child.kill('SIGKILL');
      return;
    }
    this.pending = undefined;
    pending.resolve(response);
  }

  private fail(err: Error): void {
    this.failure ??= err;
    const pending = this.pending;
    this.pending = undefined;
    pending?.reject(this.failure);
  }
}
