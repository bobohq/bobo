export type WorkerInput =
  | {
      /** A wrangler config file, relative to the repository root. */
      configPath: string;
      /** Secrets for this run. They take the place of anything in `.dev.vars`. */
      secrets?: Record<string, string>;
    }
  | {
      /** A wrangler config written out here. `main` is relative to the repository root. */
      config: Record<string, unknown>;
    };

export interface RunningWorkers {
  /** Where the first Worker listens, on this machine. */
  url: URL;
  /** Sends a request to the first Worker. A relative address is read against `url`. */
  fetch(input: string | URL, init?: RequestInit): Promise<Response>;
  close(): Promise<void>;
}

/** Starts Workers in the local Workers runtime. Close them when the test is done. */
export function startWorkers(workers: WorkerInput[]): Promise<RunningWorkers>;
