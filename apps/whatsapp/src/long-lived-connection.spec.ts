import { readFile, readdir } from "node:fs/promises";

import { createBaileysConnection } from "./baileys-connection";
import { DisconnectCode, MAXIMUM_BACKOFF_MS } from "./reconnect-policy";
import { WhatsAppStatus, WhatsAppUnavailableError, type WhatsAppConnection } from "./status";
import {
  closeUpdate,
  createFakeScheduler,
  createFakeSocketFactory,
  createFileAuthState,
  sessionDirectory,
  waitUntil,
  type FakeSocket,
} from "./testing/connection-fakes";

/**
 * A connection that stays up for days, by itself (owner, December 2026).
 *
 * ── THE BUG THESE TESTS EXIST FOR ───────────────────────────────────────────
 * After a few hours WhatsApp had to be linked again. The cause was a rule that
 * ended reconnecting after five failed attempts and CLEARED THE SESSION to
 * force a new QR. Five attempts on the 1s/2s/5s/10s/30s ladder span under a
 * minute, so every outage longer than that — a router restart, a host waking
 * from sleep, WhatsApp's own maintenance — deleted a valid pairing.
 *
 * Now five failures only turn the status into a warning (ERROR); reconnecting
 * continues at the capped delay and the session stays on disk. Only WhatsApp
 * saying the credentials are dead (401, 411) leads to a new pairing. 500 is
 * Baileys' fallback for an unnamed stream error, not a verdict on the session.
 *
 * Synthetic sockets and a temporary directory only — never a real account.
 */

const PDF = { phoneNumber: "32470000000", filename: "order.pdf", caption: "", content: Buffer.from("%PDF") };

/** Every close WhatsApp gives for an outage rather than a logout. */
const TEMPORARY_CLOSES: readonly (number | null)[] = [
  null,
  DisconnectCode.FORBIDDEN,
  405,
  DisconnectCode.TIMED_OUT,
  DisconnectCode.CONNECTION_CLOSED,
  DisconnectCode.CONNECTION_REPLACED,
  DisconnectCode.BAD_SESSION,
  DisconnectCode.UNAVAILABLE_SERVICE,
  999,
];

describe("a long-lived WhatsApp connection", () => {
  let directory: string;
  let sockets: FakeSocket[];
  let scheduler: ReturnType<typeof createFakeScheduler>;
  let auth: ReturnType<typeof createFileAuthState>;
  let statuses: WhatsAppStatus[];
  let connection: WhatsAppConnection;
  /** Indexes of sockets that already closed — a socket is live until it closes or is ended. */
  let closed: Set<number>;

  async function start(): Promise<void> {
    const socketFactory = createFakeSocketFactory();
    sockets = socketFactory.sockets;
    scheduler = createFakeScheduler();
    auth = createFileAuthState(directory);
    statuses = [];
    closed = new Set();

    connection = await createBaileysConnection(
      directory,
      { onStatusChange: (status) => statuses.push(status) },
      {
        createSocket: socketFactory.factory as never,
        loadAuthState: auth.loadAuthState as never,
        schedule: scheduler.schedule,
        cancel: scheduler.cancel,
      },
    );
  }

  const latest = () => sockets.length - 1;
  const liveSockets = () => sockets.filter((socket, index) => !socket.ended && !closed.has(index)).length;
  const storedSession = () => readFile(auth.credentialsPath, "utf8");

  function connect(index = latest()): void {
    sockets[index].emitConnectionUpdate({ connection: "open" });
  }

  function drop(index: number, statusCode: number | null): void {
    closed.add(index);
    sockets[index].emitConnectionUpdate(closeUpdate(statusCode));
  }

  /** Runs the armed reconnect and lets its socket close again. */
  function failNextAttempt(statusCode: number | null): void {
    scheduler.runLatest();
    drop(latest(), statusCode);
  }

  /** Connected with a session written to disk — what a running service looks like. */
  async function connectedWithSession(): Promise<string> {
    connect(0);
    sockets[0].emitCredsUpdate();
    await waitUntil(() => auth.writes() > 0, "the session to be written");

    return storedSession();
  }

  beforeEach(async () => {
    directory = await sessionDirectory();
    await start();
  });

  afterEach(async () => {
    await connection.close();
  });

  it("1. a connection is established from the stored session and reports CONNECTED", async () => {
    await connectedWithSession();

    expect(connection.status()).toBe(WhatsAppStatus.CONNECTED);
    expect(connection.pendingQrCode()).toBeNull();
    expect(connection.reconnectProgress()).toBeNull();
    expect(sockets).toHaveLength(1);
  });

  it("5. a temporary network outage keeps the session and recovers by itself", async () => {
    const session = await connectedWithSession();

    drop(0, null);
    failNextAttempt(null);
    failNextAttempt(null);
    scheduler.runLatest();
    connect();

    expect(connection.status()).toBe(WhatsAppStatus.CONNECTED);
    expect(await storedSession()).toBe(session);
    expect(auth.loadAuthState).toHaveBeenCalledTimes(1);
    expect(connection.pendingQrCode()).toBeNull();
  });

  it("6. five failed reconnects: a warning, the session kept, and reconnecting goes on", async () => {
    const session = await connectedWithSession();

    drop(0, 405);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      failNextAttempt(405);
    }

    expect(connection.status()).toBe(WhatsAppStatus.ERROR);
    expect(connection.statusDetail()).toContain("5 reconnect attempts failed (405); the session is kept");
    expect(connection.reconnectProgress()).toEqual({ attempt: 5, maxAttempts: 5, exhausted: true });
    expect(connection.pendingQrCode()).toBeNull();
    // The sixth attempt is armed, at the slowest step.
    expect(scheduler.active()).toBe(1);
    expect(scheduler.pending[scheduler.pending.length - 1].delayMs).toBe(MAXIMUM_BACKOFF_MS);

    for (let attempt = 6; attempt <= 40; attempt += 1) {
      failNextAttempt(405);

      expect(scheduler.active()).toBe(1);
      expect(scheduler.pending[scheduler.pending.length - 1].delayMs).toBe(MAXIMUM_BACKOFF_MS);
    }

    expect(await storedSession()).toBe(session);
    expect(await readdir(directory)).toContain("creds.json");
    expect(auth.loadAuthState).toHaveBeenCalledTimes(1);
  });

  it("6. a failing interruption keeps its ERROR between attempts: no blinking, no log line per retry", async () => {
    await connectedWithSession();

    drop(0, null);
    for (let attempt = 1; attempt <= 30; attempt += 1) {
      failNextAttempt(null);

      if (attempt > 5) {
        expect(connection.status()).toBe(WhatsAppStatus.ERROR);
      }
    }

    // CONNECTED, the drop, the first reconnect socket, back to DISCONNECTED... then ERROR once.
    expect(statuses.filter((status) => status === WhatsAppStatus.ERROR)).toHaveLength(1);
    expect(statuses.length).toBeLessThanOrEqual(14);
  });

  it("7. a reconnect that succeeds after many failures resets the count and the ladder", async () => {
    await connectedWithSession();

    drop(0, 503);
    for (let attempt = 1; attempt <= 12; attempt += 1) {
      failNextAttempt(503);
    }
    scheduler.runLatest();
    connect();

    expect(connection.status()).toBe(WhatsAppStatus.CONNECTED);
    expect(connection.reconnectProgress()).toBeNull();
    expect(connection.statusDetail()).toBeNull();

    drop(latest(), 503);

    expect(connection.status()).toBe(WhatsAppStatus.DISCONNECTED);
    expect(connection.reconnectProgress()).toEqual({ attempt: 1, maxAttempts: 5, exhausted: false });
    expect(scheduler.pending[scheduler.pending.length - 1].delayMs).toBe(1_000);
  });

  it.each([DisconnectCode.LOGGED_OUT, DisconnectCode.MULTIDEVICE_MISMATCH])(
    "8. a definitive logout (%i): reconnecting stops, the dead session is cleared, and a QR appears by itself",
    async (code) => {
      await connectedWithSession();

      drop(0, code);

      expect(connection.status()).toBe(WhatsAppStatus.PAIRING_REQUIRED);
      await waitUntil(() => sockets.length > 1, "a fresh pairing socket");

      expect(await readdir(directory)).not.toContain("creds.json");
      expect(scheduler.active()).toBe(0);
      expect(connection.reconnectProgress()).toBeNull();

      sockets[latest()].emitConnectionUpdate({ qr: "fresh-qr" });

      expect(connection.pendingQrCode()).toBe("fresh-qr");
    },
  );

  it("8. a logout in the middle of a failing outage stops the reconnecting too", async () => {
    await connectedWithSession();

    drop(0, null);
    for (let attempt = 1; attempt <= 7; attempt += 1) {
      failNextAttempt(null);
    }
    scheduler.runLatest();
    drop(latest(), DisconnectCode.LOGGED_OUT);
    await waitUntil(() => !closed.has(latest()) && sockets.length > 9, "a fresh pairing socket");

    expect(connection.status()).toBe(WhatsAppStatus.PAIRING_REQUIRED);
    expect(connection.reconnectProgress()).toBeNull();
    expect(scheduler.active()).toBe(0);

    sockets[latest()].emitConnectionUpdate({ qr: "fresh-qr" });

    expect(connection.pendingQrCode()).toBe("fresh-qr");
  });

  it("9. a server restart reloads the stored session: no QR, no new pairing", async () => {
    const session = await connectedWithSession();

    await connection.close();
    await start();
    connect(0);

    // The second process starts from what the first one wrote.
    const reloaded = (await auth.loadAuthState.mock.results[0].value) as { state: { creds: unknown } };

    expect(auth.loadAuthState).toHaveBeenCalledWith(directory);
    expect(reloaded.state.creds).toEqual(JSON.parse(session));
    expect(connection.status()).toBe(WhatsAppStatus.CONNECTED);
    expect(connection.pendingQrCode()).toBeNull();
    expect(await storedSession()).toBe(session);
  });

  it("10. every creds.update reaches the disk, in order", async () => {
    connect(0);

    for (let update = 0; update < 5; update += 1) {
      sockets[0].emitCredsUpdate();
    }
    await waitUntil(() => auth.writes() === 5, "five writes");

    expect(JSON.parse(await storedSession())).toEqual({ note: "saved", writes: 5 });
  });

  it("11. an expired QR is replaced while pairing is genuinely needed, without a backoff", async () => {
    sockets[0].emitConnectionUpdate({ qr: "qr-1" });
    drop(0, DisconnectCode.TIMED_OUT);
    sockets[latest()].emitConnectionUpdate({ qr: "qr-2" });

    expect(connection.status()).toBe(WhatsAppStatus.PAIRING_REQUIRED);
    expect(connection.pendingQrCode()).toBe("qr-2");
    expect(scheduler.active()).toBe(0);
    expect(liveSockets()).toBe(1);
  });

  it("12. never two WhatsApp clients at once, through a long run of drops and reconnects", async () => {
    await connectedWithSession();

    for (let cycle = 0; cycle < 25; cycle += 1) {
      drop(latest(), TEMPORARY_CLOSES[cycle % TEMPORARY_CLOSES.length]);

      expect(liveSockets()).toBe(0);

      scheduler.runLatest();

      expect(liveSockets()).toBe(1);

      if (cycle % 3 === 0) {
        connect();
      }
    }
  });

  it("13. no duplicate reconnect timers or listeners", async () => {
    await connectedWithSession();

    for (let cycle = 0; cycle < 20; cycle += 1) {
      drop(latest(), null);
      // A repeated close of the same socket must not arm a second timer.
      sockets[latest()].emitConnectionUpdate(closeUpdate(null));

      expect(scheduler.active()).toBe(1);

      scheduler.runLatest();
    }

    for (const socket of sockets) {
      expect(socket.listenerCount("connection.update")).toBe(1);
      expect(socket.listenerCount("creds.update")).toBe(1);
    }
  });

  it("15. sending works again after a reconnect, on the new socket", async () => {
    await connectedWithSession();

    drop(0, 428);
    failNextAttempt(428);
    scheduler.runLatest();
    connect();

    await connection.sendDocument(PDF);

    expect(sockets[latest()].sent).toHaveLength(1);
    expect(sockets[0].sent).toHaveLength(0);
  });

  it("16. nothing is ever sent by itself: connecting, dropping and reconnecting send no message", async () => {
    await connectedWithSession();

    for (let cycle = 0; cycle < 6; cycle += 1) {
      drop(latest(), null);
      scheduler.runLatest();
      connect();
    }

    expect(sockets.every((socket) => socket.sent.length === 0)).toBe(true);
  });

  it("17. a send refused during an outage is not queued, and is not delivered twice after it", async () => {
    await connectedWithSession();

    drop(0, null);

    await expect(connection.sendDocument(PDF)).rejects.toBeInstanceOf(WhatsAppUnavailableError);

    scheduler.runLatest();
    connect();

    // Nothing arrives by itself once the connection is back...
    expect(sockets.flatMap((socket) => socket.sent)).toHaveLength(0);

    // ...and the operator's one new send is exactly one message.
    await connection.sendDocument(PDF);

    expect(sockets.flatMap((socket) => socket.sent)).toHaveLength(1);
  });

  it.each(TEMPORARY_CLOSES.map((code) => [code ?? "a network error"]))(
    "18. a valid session is never reset for %s, however often it repeats",
    async (label) => {
      const code = label === "a network error" ? null : (label as number);
      const session = await connectedWithSession();

      drop(0, code);
      for (let attempt = 1; attempt <= 15; attempt += 1) {
        failNextAttempt(code);
      }

      expect(await storedSession()).toBe(session);
      expect(auth.loadAuthState).toHaveBeenCalledTimes(1);
      expect(connection.status()).not.toBe(WhatsAppStatus.PAIRING_REQUIRED);
      expect(connection.pendingQrCode()).toBeNull();
    },
  );

  /*
   * ── A NEW PAIRING, ON AN ADMINISTRATOR'S REQUEST (December 2026) ──────────
   * The automatic rules keep a session through every close WhatsApp does not
   * call a logout. This is the way out of one that is broken anyway.
   */
  describe("19. a new pairing on request", () => {
    it("from a live connection: the session is discarded, exactly one socket is live, and a QR appears", async () => {
      await connectedWithSession();

      await connection.resetPairing();

      expect(sockets[0].ended).toBe(true);
      expect(await readdir(directory)).not.toContain("creds.json");
      expect(auth.loadAuthState).toHaveBeenCalledTimes(2);
      expect(connection.status()).toBe(WhatsAppStatus.PAIRING_REQUIRED);
      expect(connection.statusDetail()).toContain("an administrator asked for a new pairing");
      expect(liveSockets()).toBe(1);

      sockets[latest()].emitConnectionUpdate({ qr: "fresh-qr" });

      expect(connection.pendingQrCode()).toBe("fresh-qr");
    });

    /** The retired socket's own close must not arm a reconnect beside the pairing socket. */
    it("ignores the close of the socket it retired", async () => {
      await connectedWithSession();

      await connection.resetPairing();
      sockets[0].emitConnectionUpdate(closeUpdate(DisconnectCode.CONNECTION_CLOSED));

      expect(scheduler.active()).toBe(0);
      expect(connection.status()).toBe(WhatsAppStatus.PAIRING_REQUIRED);
      expect(liveSockets()).toBe(1);
    });

    it("from the middle of a failing outage: the armed reconnect is dropped", async () => {
      await connectedWithSession();
      drop(0, 500);
      for (let attempt = 1; attempt <= 6; attempt += 1) {
        failNextAttempt(500);
      }

      await connection.resetPairing();

      expect(scheduler.active()).toBe(0);
      expect(connection.reconnectProgress()).toBeNull();
      expect(connection.status()).toBe(WhatsAppStatus.PAIRING_REQUIRED);
      expect(liveSockets()).toBe(1);
    });

    /** A double click must not open two pairing sockets. */
    it("runs once when asked twice at the same time", async () => {
      await connectedWithSession();
      const socketsBefore = sockets.length;

      await Promise.all([connection.resetPairing(), connection.resetPairing()]);

      expect(sockets.length).toBe(socketsBefore + 1);
      expect(liveSockets()).toBe(1);
    });

    it("pairs normally afterwards", async () => {
      await connectedWithSession();

      await connection.resetPairing();
      sockets[latest()].emitConnectionUpdate({ qr: "fresh-qr" });
      drop(latest(), DisconnectCode.RESTART_REQUIRED);
      connect();

      expect(connection.status()).toBe(WhatsAppStatus.CONNECTED);
      expect(connection.pendingQrCode()).toBeNull();
    });
  });
});

/*
 * ── DAYS OF RUNNING, ON A FAKE CLOCK ────────────────────────────────────────
 * The connection's own timers (the default `setTimeout`) on Jest's fake clock,
 * so hours pass in milliseconds. This is a SIMULATION of a long run with
 * synthetic interruptions — not a real multi-hour test against WhatsApp.
 */
describe("days of running on a fake clock", () => {
  const HOUR_MS = 60 * 60 * 1_000;

  let directory: string;
  let sockets: FakeSocket[];
  let auth: ReturnType<typeof createFileAuthState>;
  let statusChanges: number;
  let connection: WhatsAppConnection;

  beforeEach(async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });

    directory = await sessionDirectory();
    const socketFactory = createFakeSocketFactory();
    sockets = socketFactory.sockets;
    auth = createFileAuthState(directory);
    statusChanges = 0;

    // No scheduler injected: the connection arms its retries on the global clock.
    connection = await createBaileysConnection(
      directory,
      { onStatusChange: () => (statusChanges += 1) },
      { createSocket: socketFactory.factory as never, loadAuthState: auth.loadAuthState as never },
    );
  });

  afterEach(async () => {
    await connection.close();
    jest.useRealTimers();
  });

  const latest = () => sockets.length - 1;
  const connect = () => sockets[latest()].emitConnectionUpdate({ connection: "open" });
  const drop = (code: number | null) => sockets[latest()].emitConnectionUpdate(closeUpdate(code));

  /** Real filesystem work settles on I/O, not on the faked clock. */
  async function settle(condition: () => boolean): Promise<void> {
    for (let turn = 0; turn < 500 && !condition(); turn += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  async function connectedWithSession(): Promise<string> {
    connect();
    sockets[0].emitCredsUpdate();
    await settle(() => auth.writes() > 0);

    return readFile(auth.credentialsPath, "utf8");
  }

  it("2/3/4/14. with nobody looking — no page, no user, no request — a connection stays up for days", async () => {
    await connectedWithSession();

    jest.advanceTimersByTime(72 * HOUR_MS);

    expect(connection.status()).toBe(WhatsAppStatus.CONNECTED);
    expect(sockets).toHaveLength(1);
    expect(sockets[0].ended).toBe(false);
    // Nothing armed: no idle timeout, no periodic restart, no shutdown.
    expect(jest.getTimerCount()).toBe(0);
  });

  it("survives three days of drops and a two-hour outage with the session intact, then pairs on a real logout", async () => {
    const session = await connectedWithSession();
    const startedAt = Date.now();
    const closes = [null, 428, 408, 440, 503, 515, 405];

    // Day 1–3: a drop every four hours, each repaired by the first reconnect.
    for (let drop4h = 0; drop4h < 18; drop4h += 1) {
      jest.advanceTimersByTime(4 * HOUR_MS);
      drop(closes[drop4h % closes.length]);

      expect(jest.getTimerCount()).toBeLessThanOrEqual(1);

      jest.advanceTimersToNextTimer();
      connect();

      expect(connection.status()).toBe(WhatsAppStatus.CONNECTED);
    }

    // A two-hour outage: every attempt fails.
    const outageStart = Date.now();
    const changesBefore = statusChanges;

    drop(null);
    while (Date.now() - outageStart < 2 * HOUR_MS) {
      jest.advanceTimersToNextTimer();
      drop(null);

      expect(jest.getTimerCount()).toBe(1);
    }

    expect(connection.status()).toBe(WhatsAppStatus.ERROR);
    expect(connection.reconnectProgress()).toEqual({ attempt: 5, maxAttempts: 5, exhausted: true });
    expect(await readFile(auth.credentialsPath, "utf8")).toBe(session);
    expect(auth.loadAuthState).toHaveBeenCalledTimes(1);
    // About 240 failed attempts, a handful of status lines.
    expect(statusChanges - changesBefore).toBeLessThanOrEqual(12);

    // The network returns: the next attempt connects on the same session.
    jest.advanceTimersToNextTimer();
    connect();

    expect(connection.status()).toBe(WhatsAppStatus.CONNECTED);
    expect(connection.reconnectProgress()).toBeNull();
    await connection.sendDocument({ phoneNumber: "32470000000", filename: "o.pdf", caption: "", content: Buffer.from("%PDF") });
    expect(sockets[latest()].sent).toHaveLength(1);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(74 * HOUR_MS);

    // Only WhatsApp logging the device out ends it: the session goes, a QR comes.
    const before = sockets.length;

    drop(DisconnectCode.LOGGED_OUT);
    await settle(() => sockets.length > before);
    sockets[latest()].emitConnectionUpdate({ qr: "fresh-qr" });

    expect(connection.status()).toBe(WhatsAppStatus.PAIRING_REQUIRED);
    expect(connection.pendingQrCode()).toBe("fresh-qr");
    expect(await readdir(directory)).not.toContain("creds.json");
    expect(jest.getTimerCount()).toBe(0);
  });
});
