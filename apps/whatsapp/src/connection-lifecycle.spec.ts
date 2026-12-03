import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createBaileysConnection } from "./baileys-connection";
import { DisconnectCode } from "./reconnect-policy";
import { WhatsAppStatus, type WhatsAppConnection } from "./status";

/**
 * The connection lifecycle, driven by a FAKE socket and a REAL session directory.
 *
 * ── WHY THIS SHAPE ──────────────────────────────────────────────────────────
 * The behaviour worth testing is entirely about what happens BETWEEN sockets:
 * whether a drop deletes the session, whether two reconnects can run at once,
 * whether shutdown cancels a pending retry. None of that needs WhatsApp, and a
 * test that needed a real account could never run in CI.
 *
 * So the socket factory and the timer are injected, and the events Baileys
 * would emit are emitted by hand. The session directory is a real temporary
 * directory, because "does a reconnect delete the credentials" is a question
 * about files and deserves to be answered with files.
 *
 * ── THE BUG ALL OF THIS EXISTS FOR ──────────────────────────────────────────
 * An operator was scanning a QR code every morning. A closed socket was being
 * read as a logged-out account, overlapping sockets were fighting over one
 * session until WhatsApp resolved it by logging the device out, and a
 * credential write could be lost to `process.exit` on shutdown.
 */

/** The events a socket hands back, recorded so a test can emit them. */
interface FakeSocket {
  emitConnectionUpdate: (update: Record<string, unknown>) => void;
  emitCredsUpdate: () => void;
  ended: boolean;
  sent: unknown[];
}

/** A Baileys-shaped socket that does nothing until a test tells it to. */
function createFakeSocketFactory() {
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
function createFakeScheduler() {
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
function createFileAuthState(directory: string) {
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
      saveCreds: async () => {
        writes += 1;
        await writeFile(
          credentialsPath,
          JSON.stringify({ note: "saved", writes }),
          "utf8",
        );
      },
    };
  });

  return { loadAuthState, credentialsPath, writes: () => writes };
}

async function sessionDirectory(): Promise<string> {
  return mkdtemp(join(tmpdir(), "trano-whatsapp-"));
}

describe("the WhatsApp connection lifecycle", () => {
  let directory: string;
  let sockets: FakeSocket[];
  let scheduler: ReturnType<typeof createFakeScheduler>;
  let auth: ReturnType<typeof createFileAuthState>;
  let statuses: { status: WhatsAppStatus; detail: string | null }[];
  let connection: WhatsAppConnection;

  async function start(): Promise<void> {
    const socketFactory = createFakeSocketFactory();
    sockets = socketFactory.sockets;
    scheduler = createFakeScheduler();
    auth = createFileAuthState(directory);
    statuses = [];

    connection = await createBaileysConnection(
      directory,
      {
        onStatusChange: (status, detail) => statuses.push({ status, detail }),
      },
      {
        createSocket: socketFactory.factory as never,
        loadAuthState: auth.loadAuthState as never,
        schedule: scheduler.schedule,
        cancel: scheduler.cancel,
      },
    );
  }

  /** The socket opens, WhatsApp accepts it, and the service is CONNECTED. */
  function connect(index = 0): void {
    sockets[index].emitConnectionUpdate({ connection: "open" });
  }

  function drop(index: number, statusCode: number | null): void {
    sockets[index].emitConnectionUpdate({
      connection: "close",
      lastDisconnect:
        statusCode === null
          ? { error: new Error("socket hang up") }
          : { error: { output: { statusCode } } },
    });
  }

  beforeEach(async () => {
    directory = await sessionDirectory();
    await start();
  });

  afterEach(async () => {
    await connection.close();
  });

  describe("an ordinary drop", () => {
    it("reconnects and comes back without a QR", async () => {
      connect();
      expect(connection.status()).toBe(WhatsAppStatus.CONNECTED);

      drop(0, DisconnectCode.CONNECTION_CLOSED);

      expect(connection.status()).toBe(WhatsAppStatus.DISCONNECTED);
      expect(connection.pendingQrCode()).toBeNull();

      scheduler.runLatest();
      expect(connection.status()).toBe(WhatsAppStatus.CONNECTING);

      connect(1);
      expect(connection.status()).toBe(WhatsAppStatus.CONNECTED);
      expect(connection.pendingQrCode()).toBeNull();
    });

    /** The whole point of the phase: a drop must not cost the credentials. */
    it("leaves the session files untouched", async () => {
      connect();
      sockets[0].emitCredsUpdate();
      await connection.close();
      const before = await readdir(directory);

      await start();
      connect();
      drop(0, DisconnectCode.CONNECTION_CLOSED);
      scheduler.runLatest();

      expect(await readdir(directory)).toEqual(before);
      expect(before).toContain("creds.json");
    });

    it.each([
      ["a timeout", DisconnectCode.TIMED_OUT],
      ["a WhatsApp outage", DisconnectCode.UNAVAILABLE_SERVICE],
      ["a replaced connection", DisconnectCode.CONNECTION_REPLACED],
      ["a bare network error", null],
    ])("recovers from %s without pairing", (_name, code) => {
      connect();

      drop(0, code as number | null);

      expect(connection.status()).toBe(WhatsAppStatus.DISCONNECTED);
      scheduler.runLatest();
      connect(1);
      expect(connection.status()).toBe(WhatsAppStatus.CONNECTED);
    });

    /** 1s, then 2s, then 5s — and back to 1s once a connection succeeds. */
    it("backs off between attempts and resets after a success", () => {
      connect();

      drop(0, DisconnectCode.CONNECTION_CLOSED);
      expect(scheduler.pending[0].delayMs).toBe(1_000);

      scheduler.runLatest();
      drop(1, DisconnectCode.CONNECTION_CLOSED);
      expect(scheduler.pending[1].delayMs).toBe(2_000);

      scheduler.runLatest();
      drop(2, DisconnectCode.CONNECTION_CLOSED);
      expect(scheduler.pending[2].delayMs).toBe(5_000);

      scheduler.runLatest();
      connect(3);
      drop(3, DisconnectCode.CONNECTION_CLOSED);
      expect(scheduler.pending[3].delayMs).toBe(1_000);
    });
  });

  /**
   * Two sockets on one session is how a working pairing dies: WhatsApp resolves
   * the conflict by logging the device out, and the morning brings a QR code.
   */
  describe("only one connection at a time", () => {
    it("ignores a late close from a socket that was replaced", () => {
      connect();
      drop(0, DisconnectCode.CONNECTION_CLOSED);
      scheduler.runLatest();

      // The abandoned socket finally reports its own close.
      drop(0, DisconnectCode.CONNECTION_CLOSED);

      expect(scheduler.active()).toBe(0);
      expect(sockets).toHaveLength(2);
    });

    it("never schedules two reconnects at once", () => {
      connect();

      drop(0, DisconnectCode.CONNECTION_CLOSED);
      drop(0, DisconnectCode.TIMED_OUT);
      drop(0, DisconnectCode.CONNECTION_CLOSED);

      expect(scheduler.active()).toBe(1);
    });

    it("opens exactly one socket per reconnect", () => {
      connect();

      for (let round = 0; round < 4; round += 1) {
        drop(round, DisconnectCode.CONNECTION_CLOSED);
        scheduler.runLatest();
      }

      expect(sockets).toHaveLength(5);
    });

    /** A late QR from an abandoned socket must not raise a pairing alarm. */
    it("ignores a QR from a socket that was replaced", () => {
      connect();
      drop(0, DisconnectCode.CONNECTION_CLOSED);
      scheduler.runLatest();
      connect(1);

      sockets[0].emitConnectionUpdate({ qr: "stale-qr" });

      expect(connection.status()).toBe(WhatsAppStatus.CONNECTED);
      expect(connection.pendingQrCode()).toBeNull();
    });
  });

  describe("a login that needs one more socket", () => {
    /** 515 is part of the handshake: reopen at once, and do not back off. */
    it("reopens immediately without scheduling a delay", () => {
      connect();

      drop(0, DisconnectCode.RESTART_REQUIRED);

      expect(scheduler.active()).toBe(0);
      expect(sockets).toHaveLength(2);
      expect(connection.status()).toBe(WhatsAppStatus.CONNECTING);
    });
  });

  describe("a session WhatsApp has invalidated", () => {
    it.each([
      ["the phone unlinked the device", DisconnectCode.LOGGED_OUT],
      ["the session no longer decrypts", DisconnectCode.BAD_SESSION],
    ])("clears the credentials and asks for a new pairing after %s", async (
      _name,
      code,
    ) => {
      connect();
      sockets[0].emitCredsUpdate();
      await connection.close();

      await start();
      connect();
      drop(0, code as number);

      /*
       * The status flips to PAIRING_REQUIRED before the files are removed —
       * deliberately, so an operator is told what is happening at once. The end
       * state is the fresh socket, which is opened only after the old session
       * has been cleared and a new auth state loaded.
       */
      await waitUntil(
        () => sockets.length > 1,
        "the invalid session to be cleared and a fresh socket opened",
      );

      expect(connection.status()).toBe(WhatsAppStatus.PAIRING_REQUIRED);
      expect(await readdir(directory)).not.toContain("creds.json");
    });

    /**
     * ── THE SESSION DIRECTORY ITSELF IS NEVER REMOVED ─────────────────────────
     * In production it is a Docker VOLUME mounted at `/app/session`, and a
     * recursive remove finishes by unlinking the directory it was given. The
     * kernel refuses to unlink a mount point:
     *
     *     EBUSY: resource busy or locked, rmdir '/app/session'
     *
     * The clear then threw, the dead credentials survived, no fresh socket was
     * opened and no QR was ever produced — with `error.name` reported as the
     * uninformative `Error`. Every test passed throughout, because a test
     * session directory is an ordinary `mkdtemp` folder that removes happily.
     *
     * A bind mount cannot be created inside a test, so this asserts the property
     * that makes the code mount-safe instead: the contents go, the directory
     * stays. Verified against a real Docker volume separately.
     */
    it("empties the session directory without removing it", async () => {
      await writeFile(join(directory, "creds.json"), "{}");
      await mkdir(join(directory, "keys"), { recursive: true });
      await writeFile(join(directory, "keys", "app-state.json"), "{}");

      /*
       * The identity of the directory, not merely its existence. Removing and
       * recreating it leaves a directory at the same PATH, so `stat` alone
       * cannot tell the two apart — but the inode changes, and on a mount point
       * the remove would not have been permitted at all.
       */
      const before = await stat(directory);

      connect();
      sockets[0].emitCredsUpdate();
      drop(0, DisconnectCode.LOGGED_OUT);

      await waitUntil(
        () => sockets.length > 1,
        "the invalid session to be cleared and a fresh socket opened",
      );

      const after = await stat(directory);

      expect(after.ino).toBe(before.ino);

      // And genuinely emptied, nested content included.
      expect(await readdir(directory)).toEqual([]);
    });

    /** A directory that is already empty is not an error to clear. */
    it("clears an empty session directory without complaint", async () => {
      connect();
      drop(0, DisconnectCode.LOGGED_OUT);

      await waitUntil(
        () => sockets.length > 1,
        "a fresh socket after clearing an already-empty directory",
      );

      expect(connection.status()).toBe(WhatsAppStatus.PAIRING_REQUIRED);
    });

    /**
     * The failure that made the old status useless: PAIRING_REQUIRED was set
     * and no socket was ever opened again, so no QR was ever produced. The
     * status said "scan" and there was nothing to scan.
     */
    it("opens a fresh socket so a QR can actually appear", async () => {
      connect();

      drop(0, DisconnectCode.LOGGED_OUT);
      await waitUntil(() => sockets.length > 1, "a fresh socket to be opened");

      sockets[sockets.length - 1].emitConnectionUpdate({ qr: "new-qr" });

      expect(connection.status()).toBe(WhatsAppStatus.PAIRING_REQUIRED);
      expect(connection.pendingQrCode()).toBe("new-qr");
    });

    /**
     * The pairing notice stays put while the fresh socket comes up. Flipping to
     * CONNECTING for half a second would take the instruction off the
     * operator's screen and put it straight back.
     */
    it("does not blink through CONNECTING while re-pairing", async () => {
      connect();

      drop(0, DisconnectCode.LOGGED_OUT);
      await waitUntil(() => sockets.length > 1, "a fresh socket to be opened");

      expect(connection.status()).toBe(WhatsAppStatus.PAIRING_REQUIRED);
      expect(
        statuses.filter((entry) => entry.status === WhatsAppStatus.CONNECTING),
      ).toHaveLength(0);
    });

    it("returns to CONNECTED once the new pairing is scanned", async () => {
      connect();
      drop(0, DisconnectCode.LOGGED_OUT);
      await waitUntil(() => sockets.length > 1, "a fresh socket to be opened");

      const fresh = sockets.length - 1;
      sockets[fresh].emitConnectionUpdate({ qr: "new-qr" });
      sockets[fresh].emitCredsUpdate();
      connect(fresh);

      expect(connection.status()).toBe(WhatsAppStatus.CONNECTED);
      expect(connection.pendingQrCode()).toBeNull();
    });
  });

  /**
   * A fresh pairing that cannot get started, which used to be fatal.
   *
   * The catch reported the failure and returned, so no socket was ever opened
   * again and no QR could appear. The EBUSY cause is fixed, but a full disk, a
   * read-only mount or a permission change would dead-end the service in
   * exactly the same way — and unlike a dead session, those recover by
   * themselves. So it retries, and it retries the CLEAR rather than the socket:
   * the credentials WhatsApp rejected are still on disk.
   */
  describe("a session that cannot be cleared", () => {
    function readOnlyFilesystem(): NodeJS.ErrnoException {
      const failure: NodeJS.ErrnoException = new Error(
        "EROFS: read-only file system, open '/app/session/creds.json'",
      );

      failure.code = "EROFS";

      return failure;
    }

    /** Lets the clear fail exactly once, then waits for it to be reported. */
    async function failOnce(): Promise<void> {
      auth.loadAuthState.mockRejectedValueOnce(readOnlyFilesystem());

      connect();
      drop(0, DisconnectCode.LOGGED_OUT);

      await waitUntil(
        () => connection.status() === WhatsAppStatus.ERROR,
        "the failed clear to be reported",
      );
    }

    it("says which stage failed and with which errno", async () => {
      await failOnce();

      const { detail } = statuses[statuses.length - 1];

      expect(detail).toContain("reloading the empty auth state");
      expect(detail).toContain("Error: EROFS");
    });

    /** The message carries the session path, so it is still withheld. */
    it("keeps the path out of the reported status", async () => {
      await failOnce();

      expect(statuses[statuses.length - 1].detail).not.toContain("/app/session");
    });

    it("arms a retry instead of stopping for good", async () => {
      await failOnce();

      expect(scheduler.active()).toBe(1);
    });

    it("retries the clear rather than opening a socket on dead credentials", async () => {
      await failOnce();
      const before = sockets.length;

      scheduler.runLatest();

      await waitUntil(
        () => sockets.length > before,
        "the retried pairing to open a fresh socket",
      );
      expect(connection.status()).toBe(WhatsAppStatus.PAIRING_REQUIRED);
      // Start, the attempt that failed, and the one that succeeded.
      expect(auth.loadAuthState).toHaveBeenCalledTimes(3);
    });

    it("climbs the ladder while the filesystem stays broken", async () => {
      auth.loadAuthState.mockRejectedValueOnce(readOnlyFilesystem());
      await failOnce();

      expect(scheduler.pending[0].delayMs).toBe(1_000);

      scheduler.runLatest();

      await waitUntil(
        () => scheduler.pending.length === 2,
        "the second retry to be armed",
      );
      expect(scheduler.pending[1].delayMs).toBe(2_000);
    });

    /** Shutdown still wins: a retry armed here must not outlive the service. */
    it("cancels the retry on shutdown", async () => {
      await failOnce();

      await connection.close();

      expect(scheduler.active()).toBe(0);
    });
  });

  /**
   * A refused account, which used to be the end of the service.
   *
   * It reported ERROR, armed nothing, and stayed that way until somebody
   * restarted the container. A 403 is not always permanent, so it now retries
   * like any other drop — and, crucially, keeps the session, because being
   * refused is not being logged out.
   */
  describe("an account WhatsApp refuses", () => {
    it("retries instead of stopping for good", async () => {
      await writeFile(join(directory, "creds.json"), "{}");
      connect();

      drop(0, DisconnectCode.FORBIDDEN);

      expect(connection.status()).toBe(WhatsAppStatus.DISCONNECTED);
      expect(scheduler.active()).toBe(1);
      expect(await readdir(directory)).toEqual(["creds.json"]);
    });

    it("names the code so a blocked account is visible in the log", () => {
      connect();

      drop(0, DisconnectCode.FORBIDDEN);

      expect(statuses[statuses.length - 1].detail).toContain("403");
    });

    it("comes back if WhatsApp lifts the restriction", () => {
      connect();

      drop(0, DisconnectCode.FORBIDDEN);
      scheduler.runLatest();
      connect(1);

      expect(connection.status()).toBe(WhatsAppStatus.CONNECTED);
    });
  });

  /**
   * The QR window running out, which is NOT a failed connection.
   *
   * ── WHAT WENT WRONG BEFORE ──────────────────────────────────────────────
   * Baileys hands out a fixed number of QR refs and then ends the socket with
   * 408 — the same code a dead network gives. That was read as a failure, so it
   * climbed the backoff ladder, and because the counter only resets on a
   * successful open and pairing never opens, it pinned at thirty seconds. The
   * running service showed 160 seconds of QR followed by a blank half-minute,
   * 569 times over two days, and never paired.
   *
   * The socket having issued a code is what tells the two apart.
   */
  describe("the QR window expiring", () => {
    /** Puts the connection where an operator waiting to scan actually is. */
    function offerQr(index: number, qr: string): void {
      sockets[index].emitConnectionUpdate({ qr });
    }

    it("reopens at once rather than waiting out a backoff", () => {
      offerQr(0, "qr-1");

      drop(0, DisconnectCode.TIMED_OUT);

      expect(sockets).toHaveLength(2);
      expect(scheduler.active()).toBe(0);
    });

    it("does not count as a failure", () => {
      offerQr(0, "qr-1");
      drop(0, DisconnectCode.TIMED_OUT);
      offerQr(1, "qr-2");
      drop(1, DisconnectCode.TIMED_OUT);
      offerQr(2, "qr-3");
      drop(2, DisconnectCode.TIMED_OUT);

      /*
       * Three expired windows, and then a genuine drop. The ladder must still
       * be at its first rung: had the rotations counted, this would be 10s.
       */
      connect(3);
      drop(3, DisconnectCode.CONNECTION_CLOSED);

      expect(scheduler.pending[scheduler.pending.length - 1].delayMs).toBe(
        1_000,
      );
    });

    it("makes a new QR available", () => {
      offerQr(0, "qr-1");
      drop(0, DisconnectCode.TIMED_OUT);

      offerQr(1, "qr-2");

      expect(connection.pendingQrCode()).toBe("qr-2");
    });

    /** The spent code is dead the moment its socket closes. */
    it("stops offering the expired code while the next one is on its way", () => {
      offerQr(0, "qr-1");

      drop(0, DisconnectCode.TIMED_OUT);

      expect(connection.pendingQrCode()).toBeNull();
    });

    /** Somebody still has to scan, so the notice stays on screen. */
    it("keeps saying that pairing is required", () => {
      offerQr(0, "qr-1");

      drop(0, DisconnectCode.TIMED_OUT);

      expect(connection.status()).toBe(WhatsAppStatus.PAIRING_REQUIRED);
    });

    it("touches no credentials", async () => {
      await writeFile(join(directory, "creds.json"), "{}");
      offerQr(0, "qr-1");

      drop(0, DisconnectCode.TIMED_OUT);

      expect(await readdir(directory)).toEqual(["creds.json"]);
      expect(auth.loadAuthState).toHaveBeenCalledTimes(1);
    });

    /**
     * The throttle that keeps this from becoming a tight loop. A socket that
     * never got as far as a QR did not run out of them — WhatsApp is
     * unreachable — and that must still back off.
     */
    it("keeps the ordinary backoff when the socket never showed a QR", () => {
      drop(0, DisconnectCode.TIMED_OUT);

      expect(scheduler.active()).toBe(1);
      expect(scheduler.pending[0].delayMs).toBe(1_000);
      expect(connection.status()).toBe(WhatsAppStatus.DISCONNECTED);
    });

    /** A connected session that times out is a network problem, as before. */
    it("keeps the ordinary backoff after a connected socket times out", () => {
      connect();

      drop(0, DisconnectCode.TIMED_OUT);

      expect(scheduler.active()).toBe(1);
      expect(connection.status()).toBe(WhatsAppStatus.DISCONNECTED);
    });

    /** One socket at a time still holds when the rotation is immediate. */
    it("leaves exactly one live socket per rotation", () => {
      offerQr(0, "qr-1");
      drop(0, DisconnectCode.TIMED_OUT);

      // The abandoned socket reports its own close afterwards, as they do.
      drop(0, DisconnectCode.TIMED_OUT);

      expect(sockets).toHaveLength(2);
      expect(scheduler.active()).toBe(0);
    });
  });

  describe("the QR is only offered when pairing is genuinely required", () => {
    it.each([
      WhatsAppStatus.CONNECTED,
      WhatsAppStatus.CONNECTING,
      WhatsAppStatus.DISCONNECTED,
    ])("returns no QR while %s", (status) => {
      connect();

      if (status === WhatsAppStatus.DISCONNECTED) {
        drop(0, DisconnectCode.CONNECTION_CLOSED);
      }

      if (status === WhatsAppStatus.CONNECTING) {
        drop(0, DisconnectCode.RESTART_REQUIRED);
      }

      expect(connection.status()).toBe(status);
      expect(connection.pendingQrCode()).toBeNull();
    });

    /** A first run with no session: this is the one case that shows a QR. */
    it("offers the QR on a first pairing", () => {
      sockets[0].emitConnectionUpdate({ qr: "first-qr" });

      expect(connection.status()).toBe(WhatsAppStatus.PAIRING_REQUIRED);
      expect(connection.pendingQrCode()).toBe("first-qr");
    });
  });

  describe("shutting down", () => {
    it("cancels a pending reconnect", async () => {
      connect();
      drop(0, DisconnectCode.CONNECTION_CLOSED);
      expect(scheduler.active()).toBe(1);

      await connection.close();

      expect(scheduler.active()).toBe(0);
    });

    it("opens no further sockets", async () => {
      connect();
      drop(0, DisconnectCode.CONNECTION_CLOSED);

      await connection.close();
      scheduler.runLatest();
      drop(0, DisconnectCode.CONNECTION_CLOSED);

      expect(sockets).toHaveLength(1);
    });

    /**
     * `end()` closes the websocket. `logout()` would revoke the pairing on
     * WhatsApp's side, and is never called anywhere in this service — which is
     * what makes an ordinary restart free.
     */
    it("closes the socket without logging out", async () => {
      connect();
      sockets[0].emitCredsUpdate();

      await connection.close();

      expect(sockets[0].ended).toBe(true);
      expect(await readdir(directory)).toContain("creds.json");
    });

    /** The other way a session dies: a write lost to `process.exit`. */
    it("waits for the last credential write to reach disk", async () => {
      connect();
      sockets[0].emitCredsUpdate();

      await connection.close();

      const saved = JSON.parse(await readFile(auth.credentialsPath, "utf8"));
      expect(saved).toMatchObject({ note: "saved" });
    });
  });

  describe("reusing a stored session", () => {
    /**
     * The requirement in one test: pair, destroy the service, start a new one,
     * and come up CONNECTED from the files on disk with no QR anywhere.
     */
    it("starts from the persisted credentials and needs no QR", async () => {
      sockets[0].emitConnectionUpdate({ qr: "first-qr" });
      sockets[0].emitCredsUpdate();
      connect();
      await connection.close();

      await start();

      expect(auth.loadAuthState).toHaveBeenCalledWith(directory);
      expect(connection.status()).toBe(WhatsAppStatus.CONNECTING);
      expect(connection.pendingQrCode()).toBeNull();

      connect();

      expect(connection.status()).toBe(WhatsAppStatus.CONNECTED);
      expect(connection.pendingQrCode()).toBeNull();
    });

    it("loads the credentials the previous run wrote", async () => {
      sockets[0].emitCredsUpdate();
      connect();
      await connection.close();

      const stored = JSON.parse(await readFile(auth.credentialsPath, "utf8"));

      await start();

      expect(stored).toMatchObject({ note: "saved" });
      expect(await readdir(directory)).toContain("creds.json");
    });
  });

  describe("sending", () => {
    it("is refused while reconnecting, and nothing is queued", async () => {
      connect();
      drop(0, DisconnectCode.CONNECTION_CLOSED);

      await expect(
        connection.sendDocument({
          phoneNumber: "32470112233",
          filename: "a.pdf",
          caption: "TRANO",
          content: Buffer.from("%PDF"),
        }),
      ).rejects.toThrow(/not available/i);

      scheduler.runLatest();
      connect(1);

      expect(sockets[1].sent).toHaveLength(0);
    });

    it("works again once the connection is back", async () => {
      connect();
      drop(0, DisconnectCode.CONNECTION_CLOSED);
      scheduler.runLatest();
      connect(1);

      await connection.sendDocument({
        phoneNumber: "32470112233",
        filename: "a.pdf",
        caption: "TRANO",
        content: Buffer.from("%PDF"),
      });

      expect(sockets[1].sent).toHaveLength(1);
    });
  });

  /*
   * Why the service is in its state, published beside it (December 2026), so
   * an operator sees which close keeps it reconnecting. Read, never acted on:
   * the lifecycle above decides exactly as before.
   */
  describe("the published reason", () => {
    it("is null while connected", () => {
      connect();

      expect(connection.statusDetail()).toBeNull();
    });

    it("names the close code during an ordinary reconnect, and keeps the session and the QR away", async () => {
      sockets[0].emitCredsUpdate();
      connect();
      drop(0, 440);

      expect(connection.status()).toBe(WhatsAppStatus.DISCONNECTED);
      expect(connection.statusDetail()).toContain("(440)");
      expect(connection.pendingQrCode()).toBeNull();
      await waitUntil(() => auth.writes() > 0, "the session to be written");
      expect(await readdir(directory)).toContain("creds.json");
      // Exactly one retry armed, and the session left alone.
      expect(scheduler.active()).toBe(1);
    });

    it("follows the ladder: the latest close and delay", () => {
      connect();
      drop(0, 428);
      scheduler.runLatest();
      drop(1, 428);

      expect(connection.status()).toBe(WhatsAppStatus.DISCONNECTED);
      expect(connection.statusDetail()).toContain("reconnect attempt 2/5 in 2s");
      // One armed retry, never two.
      expect(scheduler.active()).toBe(1);
    });

    it("says a QR is waiting once WhatsApp offers one, and clears once the scan connects", () => {
      sockets[0].emitConnectionUpdate({ qr: "qr-1" });

      expect(connection.status()).toBe(WhatsAppStatus.PAIRING_REQUIRED);
      expect(connection.pendingQrCode()).toBe("qr-1");
      expect(connection.statusDetail()).toContain("QR");

      connect();

      expect(connection.status()).toBe(WhatsAppStatus.CONNECTED);
      expect(connection.pendingQrCode()).toBeNull();
      expect(connection.statusDetail()).toBeNull();
    });
  });

  /*
   * ── AT MOST FIVE AUTOMATIC RECONNECTS, THEN A NEW QR (owner, December 2026) ─
   * The screenshot's case: every reconnect closes with 405 and the service said
   * "retrying in 30s" for ever. Now one interruption gets five automatic
   * reconnects; when the fifth fails too, the timers stop, the session is
   * cleared and a fresh socket offers a QR — no button, no sixth attempt.
   */
  describe("at most five automatic reconnects", () => {
    /** Runs the armed reconnect and lets its socket close again with `code`. */
    function failNextAttempt(code: number | null): void {
      scheduler.runLatest();
      drop(sockets.length - 1, code);
    }

    /** Connected with a saved session, then dropped: reconnect attempt 1 is armed. */
    async function connectedThenDropped(code: number | null): Promise<void> {
      connect();
      sockets[0].emitCredsUpdate();
      await waitUntil(() => auth.writes() > 0, "the session to be written");
      drop(0, code);
    }

    it("1. a healthy connection schedules nothing and reports no attempts", () => {
      connect();

      expect(scheduler.active()).toBe(0);
      expect(connection.reconnectProgress()).toBeNull();
      expect(sockets).toHaveLength(1);
    });

    it("2/3/4. counts each reconnect once: attempt 1 after the drop, 2 to 5 after each failure", async () => {
      await connectedThenDropped(405);

      expect(connection.reconnectProgress()).toEqual({ attempt: 1, maxAttempts: 5, exhausted: false });
      expect(connection.statusDetail()).toContain("reconnect attempt 1/5");

      for (const attempt of [2, 3, 4, 5]) {
        failNextAttempt(405);

        expect(connection.status()).toBe(WhatsAppStatus.DISCONNECTED);
        expect(connection.reconnectProgress()).toEqual({ attempt, maxAttempts: 5, exhausted: false });
        expect(scheduler.active()).toBe(1);
      }
      // The session is untouched while attempts remain.
      expect(await readdir(directory)).toContain("creds.json");
    });

    it("5/6/7/8. the screenshot's 405: after the fifth failure no sixth attempt — the session is cleared and a QR offered", async () => {
      await connectedThenDropped(405);
      for (let attempt = 2; attempt <= 5; attempt += 1) {
        failNextAttempt(405);
      }
      // Attempt 5 opens its socket; only then is the count of sockets taken.
      scheduler.runLatest();
      const socketsBefore = sockets.length;

      drop(sockets.length - 1, 405);

      // No timer left: nothing will try a sixth time.
      expect(scheduler.active()).toBe(0);
      expect(connection.status()).toBe(WhatsAppStatus.PAIRING_REQUIRED);
      expect(connection.statusDetail()).toContain("5 automatic reconnects failed");
      expect(connection.statusDetail()).not.toContain("retrying");

      await waitUntil(() => sockets.length > socketsBefore, "the session to be cleared and a fresh socket opened");

      // Only the WhatsApp session files went; the directory itself stays.
      expect(await readdir(directory)).not.toContain("creds.json");
      expect(scheduler.active()).toBe(0);
      expect(connection.reconnectProgress()).toEqual({ attempt: 5, maxAttempts: 5, exhausted: true });

      sockets[sockets.length - 1].emitConnectionUpdate({ qr: "fresh-qr" });

      expect(connection.status()).toBe(WhatsAppStatus.PAIRING_REQUIRED);
      expect(connection.pendingQrCode()).toBe("fresh-qr");
    });

    it("11. repeated close events of one attempt count it once", async () => {
      await connectedThenDropped(405);
      scheduler.runLatest();

      const attemptSocket = sockets.length - 1;

      drop(attemptSocket, 405);
      drop(attemptSocket, 405);
      drop(attemptSocket, 405);

      expect(connection.reconnectProgress()).toEqual({ attempt: 2, maxAttempts: 5, exhausted: false });
      expect(scheduler.active()).toBe(1);
    });

    it("10. reading the status or the QR never counts or schedules anything", async () => {
      await connectedThenDropped(405);

      for (let read = 0; read < 20; read += 1) {
        connection.status();
        connection.pendingQrCode();
        connection.statusDetail();
        connection.reconnectProgress();
      }

      expect(connection.reconnectProgress()).toEqual({ attempt: 1, maxAttempts: 5, exhausted: false });
      expect(scheduler.active()).toBe(1);
      expect(sockets).toHaveLength(1);
    });

    it("12/13. a success at attempt 3 resets the count; a later drop gets five again", async () => {
      await connectedThenDropped(428);
      failNextAttempt(428);
      scheduler.runLatest();
      connect(sockets.length - 1);

      expect(connection.status()).toBe(WhatsAppStatus.CONNECTED);
      expect(connection.reconnectProgress()).toBeNull();

      drop(sockets.length - 1, 428);

      expect(connection.reconnectProgress()).toEqual({ attempt: 1, maxAttempts: 5, exhausted: false });
      expect(await readdir(directory)).toContain("creds.json");
    });

    it("14. a QR expiring during the new pairing is replaced and does not count", async () => {
      await connectedThenDropped(405);
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        failNextAttempt(405);
      }
      await waitUntil(() => connection.reconnectProgress()?.exhausted === true && sockets.length > 6, "the fresh socket");

      const pairing = sockets.length - 1;

      sockets[pairing].emitConnectionUpdate({ qr: "qr-1" });
      drop(pairing, DisconnectCode.TIMED_OUT);
      sockets[sockets.length - 1].emitConnectionUpdate({ qr: "qr-2" });

      expect(connection.pendingQrCode()).toBe("qr-2");
      expect(connection.status()).toBe(WhatsAppStatus.PAIRING_REQUIRED);
      expect(scheduler.active()).toBe(0);
    });

    it("18. a pairing socket that drops before showing a QR retries on the backoff, stays PAIRING_REQUIRED, and never re-clears", async () => {
      await connectedThenDropped(405);
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        failNextAttempt(405);
      }
      await waitUntil(() => sockets.length > 6, "the fresh socket");
      const loads = auth.loadAuthState.mock.calls.length;

      for (let drops = 0; drops < 8; drops += 1) {
        drop(sockets.length - 1, 405);

        expect(connection.status()).toBe(WhatsAppStatus.PAIRING_REQUIRED);
        expect(scheduler.active()).toBe(1);

        scheduler.runLatest();
      }

      // No new clear and no new auth state: only sockets, one at a time, on the backoff.
      expect(auth.loadAuthState.mock.calls.length).toBe(loads);
      expect(connection.reconnectProgress()).toEqual({ attempt: 5, maxAttempts: 5, exhausted: true });
    });

    it("9/17. scanning the new QR connects, resets everything, and sending works again", async () => {
      await connectedThenDropped(405);
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        failNextAttempt(405);
      }
      await waitUntil(() => sockets.length > 6, "the fresh socket");

      const fresh = sockets.length - 1;

      sockets[fresh].emitConnectionUpdate({ qr: "fresh-qr" });
      sockets[fresh].emitCredsUpdate();
      connect(fresh);

      expect(connection.status()).toBe(WhatsAppStatus.CONNECTED);
      expect(connection.pendingQrCode()).toBeNull();
      expect(connection.reconnectProgress()).toBeNull();

      await connection.sendDocument({ phoneNumber: "32470000000", filename: "order.pdf", caption: "", content: Buffer.from("%PDF") });

      expect(sockets[fresh].sent).toHaveLength(1);
    });

    it("15. an interruption the first reconnect repairs keeps the session and offers no QR", async () => {
      await connectedThenDropped(428);
      scheduler.runLatest();
      connect(1);

      expect(connection.status()).toBe(WhatsAppStatus.CONNECTED);
      expect(connection.pendingQrCode()).toBeNull();
      expect(auth.loadAuthState).toHaveBeenCalledTimes(1);
      expect(await readdir(directory)).toContain("creds.json");
    });

    it("16. never two live sockets: each attempt opens exactly one, only after the previous closed", async () => {
      await connectedThenDropped(405);

      for (let attempt = 1; attempt <= 4; attempt += 1) {
        const before = sockets.length;

        failNextAttempt(405);

        expect(sockets.length).toBe(before + 1);
        expect(scheduler.active()).toBeLessThanOrEqual(1);
      }
    });

    it("20. shutting down mid-ladder cancels the timer; a restart starts afresh with the session", async () => {
      await connectedThenDropped(405);
      failNextAttempt(405);
      await connection.close();

      expect(scheduler.active()).toBe(0);

      await start();

      expect(connection.reconnectProgress()).toBeNull();
      expect(sockets).toHaveLength(1);
      expect(await readdir(directory)).toContain("creds.json");
    });
  });
});

/**
 * Waits for a condition the connection reaches asynchronously.
 *
 * Clearing an invalid session touches the real filesystem — `rm`, `mkdir`, then
 * reloading the auth state — so a handful of microtask ticks is not enough.
 * This polls on real timers instead, which is what those operations resolve on.
 */
async function waitUntil(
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

/*
 * ── THE WHATSAPP WEB VERSION (December 2026) ────────────────────────────────
 * WhatsApp refuses a retired client version with 405 — every socket, a stored
 * session and a fresh pairing alike, so no QR can ever appear. Each socket now
 * presents the version WhatsApp currently serves, read at start and again
 * after a 405.
 */
describe("the WhatsApp Web version every socket presents", () => {
  let directory: string;
  let connection: WhatsAppConnection;

  afterEach(async () => {
    await connection.close();
  });

  async function startWith(resolveVersion: jest.Mock) {
    directory = await sessionDirectory();

    const socketFactory = createFakeSocketFactory();
    const scheduler = createFakeScheduler();
    const auth = createFileAuthState(directory);
    const versions: (string | null)[] = [];

    connection = await createBaileysConnection(
      directory,
      { onVersion: (version) => versions.push(version) },
      {
        createSocket: socketFactory.factory as never,
        loadAuthState: auth.loadAuthState as never,
        schedule: scheduler.schedule,
        cancel: scheduler.cancel,
        resolveVersion,
      },
    );

    const presented = () =>
      socketFactory.factory.mock.calls.map((call) => (call as unknown as [{ version?: number[] }])[0].version ?? null);

    return { sockets: socketFactory.sockets, scheduler, presented, versions };
  }

  it("presents the current version on the first socket, read once before it opens", async () => {
    const resolveVersion = jest.fn().mockResolvedValue([2, 3000, 1099999999]);
    const { presented, versions } = await startWith(resolveVersion);

    expect(presented()).toEqual([[2, 3000, 1099999999]]);
    expect(resolveVersion).toHaveBeenCalledTimes(1);
    expect(versions).toEqual(["2.3000.1099999999"]);
  });

  it("the screenshot's case: a 405 on the pairing socket reads the version again, and the next socket presents it — then the QR comes", async () => {
    const resolveVersion = jest
      .fn()
      .mockResolvedValueOnce([2, 3000, 1000000001])
      .mockResolvedValueOnce([2, 3000, 1000000002]);
    const { sockets, scheduler, presented } = await startWith(resolveVersion);

    // A first pairing: no session, the socket is refused for its version.
    sockets[0].emitConnectionUpdate({
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: 405 } } },
    });
    await waitUntil(() => resolveVersion.mock.calls.length === 2, "the version to be read again");
    await new Promise((resolve) => setTimeout(resolve, 0));

    scheduler.runLatest();

    expect(presented()).toEqual([
      [2, 3000, 1000000001],
      [2, 3000, 1000000002],
    ]);

    sockets[1].emitConnectionUpdate({ qr: "qr-at-last" });

    expect(connection.status()).toBe(WhatsAppStatus.PAIRING_REQUIRED);
    expect(connection.pendingQrCode()).toBe("qr-at-last");
  });

  it("does not read the version again for an ordinary drop", async () => {
    const resolveVersion = jest.fn().mockResolvedValue([2, 3000, 1000000001]);
    const { sockets, scheduler } = await startWith(resolveVersion);

    sockets[0].emitConnectionUpdate({ connection: "open" });
    sockets[0].emitConnectionUpdate({
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: DisconnectCode.CONNECTION_CLOSED } } },
    });
    scheduler.runLatest();

    expect(resolveVersion).toHaveBeenCalledTimes(1);
  });

  it("a version that cannot be read: no crash, the socket opens with Baileys' own", async () => {
    const resolveVersion = jest.fn().mockRejectedValue(new Error("web.whatsapp.com unreachable"));
    const { presented, versions } = await startWith(resolveVersion);

    expect(presented()).toEqual([null]);
    expect(versions).toEqual([]);
    expect(connection.status()).toBe(WhatsAppStatus.CONNECTING);
  });

  it("keeps the last known version when a later read fails", async () => {
    const resolveVersion = jest
      .fn()
      .mockResolvedValueOnce([2, 3000, 1000000001])
      .mockRejectedValueOnce(new Error("unreachable"));
    const { sockets, scheduler, presented } = await startWith(resolveVersion);

    sockets[0].emitConnectionUpdate({
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: 405 } } },
    });
    await waitUntil(() => resolveVersion.mock.calls.length === 2, "the version to be read again");
    await new Promise((resolve) => setTimeout(resolve, 0));
    scheduler.runLatest();

    expect(presented()).toEqual([
      [2, 3000, 1000000001],
      [2, 3000, 1000000001],
    ]);
  });
});
