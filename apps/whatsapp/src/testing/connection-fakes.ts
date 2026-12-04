import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The stand-ins the connection lifecycle specs share: a Baileys-shaped socket
 * that does nothing until a test tells it to, a controllable scheduler, and an
 * auth state backed by a REAL directory — "does a reconnect delete the
 * credentials" is a question about files and deserves to be answered with files.
 *
 * Test code only. No real WhatsApp account is ever involved.
 */

/** The events a socket hands back, recorded so a test can emit them. */
export interface FakeSocket {
  emitConnectionUpdate: (update: Record<string, unknown>) => void;
  emitCredsUpdate: () => void;
  /** How many handlers the connection registered per event, to catch duplicates. */
  listenerCount: (event: string) => number;
  ended: boolean;
  sent: unknown[];
}

export function createFakeSocketFactory() {
  const sockets: FakeSocket[] = [];

  const factory = jest.fn(() => {
    const handlers: Record<string, ((payload: never) => void)[]> = {};
    const socket: FakeSocket = {
      ended: false,
      sent: [],
      emitConnectionUpdate: (update) => {
        for (const handler of handlers["connection.update"] ?? []) {
          handler(update as never);
        }
      },
      emitCredsUpdate: () => {
        for (const handler of handlers["creds.update"] ?? []) {
          handler(undefined as never);
        }
      },
      listenerCount: (event) => handlers[event]?.length ?? 0,
    };

    sockets.push(socket);

    return {
      ev: {
        on: (event: string, handler: (payload: never) => void) => {
          (handlers[event] ??= []).push(handler);
        },
      },
      end: () => {
        socket.ended = true;
      },
      sendMessage: (_jid: string, message: unknown) => {
        socket.sent.push(message);

        return Promise.resolve();
      },
    };
  });

  return { factory, sockets };
}

/** A controllable clock: a test decides when a scheduled reconnect runs. */
export function createFakeScheduler() {
  const pending: {
    run: () => void;
    delayMs: number;
    cancelled: boolean;
    fired: boolean;
  }[] = [];

  return {
    pending,
    schedule: ((run: () => void, delayMs: number) => {
      const entry = { run, delayMs, cancelled: false, fired: false };
      pending.push(entry);

      return entry as unknown as NodeJS.Timeout;
    }) as never,
    cancel: ((timer: unknown) => {
      (timer as { cancelled: boolean }).cancelled = true;
    }) as never,
    /** Runs the most recently scheduled reconnect, if it is still armed. */
    runLatest(): void {
      const entry = pending[pending.length - 1];

      if (entry && !entry.cancelled && !entry.fired) {
        entry.fired = true;
        entry.run();
      }
    },
    /** Timers still waiting to fire — neither cancelled nor already run. */
    active(): number {
      return pending.filter((entry) => !entry.cancelled && !entry.fired).length;
    },
  };
}

/** A Baileys-shaped auth state backed by a real directory. */
export function createFileAuthState(directory: string) {
  const credentialsPath = join(directory, "creds.json");
  let writes = 0;

  const loadAuthState = jest.fn(async (path: string) => {
    let existing: unknown = { note: "fresh" };

    try {
      existing = JSON.parse(await readFile(join(path, "creds.json"), "utf8"));
    } catch {
      // No session yet, which is what a first run looks like.
    }

    return {
      state: { creds: existing, keys: {} },
      // Counted once the write is on disk, so "a write happened" means a
      // test can read it back.
      saveCreds: async () => {
        const next = writes + 1;

        await writeFile(
          credentialsPath,
          JSON.stringify({ note: "saved", writes: next }),
          "utf8",
        );
        writes = next;
      },
    };
  });

  return { loadAuthState, credentialsPath, writes: () => writes };
}

export async function sessionDirectory(): Promise<string> {
  return mkdtemp(join(tmpdir(), "trano-whatsapp-"));
}

/** The close Baileys reports: a Boom-shaped error with a code, or a bare network error. */
export function closeUpdate(statusCode: number | null): Record<string, unknown> {
  return {
    connection: "close",
    lastDisconnect:
      statusCode === null
        ? { error: new Error("socket hang up") }
        : { error: { output: { statusCode } } },
  };
}

/**
 * Waits for a condition the connection reaches asynchronously.
 *
 * Clearing an invalid session touches the real filesystem — `rm`, `mkdir`, then
 * reloading the auth state — so a handful of microtask ticks is not enough.
 * This polls on real timers instead, which is what those operations resolve on.
 */
export async function waitUntil(
  condition: () => boolean,
  description: string,
): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (condition()) {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  throw new Error(`timed out waiting for ${description}`);
}
