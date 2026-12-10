import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

import type makeWASocket from "@whiskeysockets/baileys";
import type { useMultiFileAuthState, WASocket } from "@whiskeysockets/baileys";
import pino from "pino";

import { createCredentialWriter } from "./credential-writer";
import { toJid } from "./jid";
import {
  CloseAction,
  RECONNECT_WARNING_AFTER_ATTEMPTS,
  backoffDelayMs,
  decideAfterClose,
} from "./reconnect-policy";
import {
  WhatsAppStatus,
  WhatsAppUnavailableError,
  type ReconnectProgress,
  type SendDocumentRequest,
  type WhatsAppConnection,
} from "./status";

/**
 * The WhatsApp Web connection, and the ONLY file in TRANO that knows Baileys.
 *
 * ── WHY THE LIBRARY IS SEALED IN HERE ───────────────────────────────────────
 * This is an UNOFFICIAL integration: it drives WhatsApp Web the way a browser
 * would, which is not something WhatsApp supports and which can get a number
 * blocked. Baileys is imported nowhere else — not in the HTTP layer, not in the
 * backend, and certainly not in the Trip domain. Swapping to the official Cloud
 * API means writing another `WhatsAppConnection`.
 *
 * ── THE SESSION IS THE ACCOUNT, AND IT IS PRECIOUS ──────────────────────────
 * `useMultiFileAuthState` writes the pairing keys as files under the session
 * directory. Those files ARE the logged-in WhatsApp account. They survive
 * restarts, rebuilds and `docker compose down` because they live on a named
 * volume, and NOTHING in this file deletes them except the one branch where
 * WhatsApp has explicitly said they are dead — see `CloseAction`.
 *
 * `logout()` is never called anywhere. It would revoke the pairing, and an
 * ordinary restart would then cost somebody a trip to their phone.
 *
 * ── ONE SOCKET AT A TIME ────────────────────────────────────────────────────
 * Every socket is stamped with a generation number, and events from a socket
 * that is no longer the current one are ignored. Without that guard a closing
 * socket's late events schedule reconnects of their own, two sockets end up
 * live, WhatsApp replaces one with the other, and the resulting fight ends in a
 * genuine logout — which is exactly the daily-QR symptom this phase exists to
 * remove.
 * ────────────────────────────────────────────────────────────────────────────
 */

/** Baileys is chatty at info level and its logs would carry message content. */
const SILENT_LOGGER = pino({ level: "silent" });

/**
 * Baileys, loaded on FIRST USE rather than at module load.
 *
 * ── WHY LAZILY ──────────────────────────────────────────────────────────────
 * Baileys 7 ships as ESM. Node loads it happily, but the CommonJS test runner
 * cannot — so a static import at the top of this file would make the whole
 * module unloadable in a test, and the lifecycle below (reconnect, backoff,
 * session preservation, shutdown) is precisely what needs testing.
 *
 * Loading it here instead means a test that supplies its own socket factory
 * never touches the library at all, while production still gets the real one.
 */
type Baileys = {
  default: typeof makeWASocket;
  useMultiFileAuthState: typeof useMultiFileAuthState;
  fetchLatestWaWebVersion: () => Promise<{ version: WaWebVersion; isLatest: boolean }>;
};

/** A WhatsApp Web client version, as Baileys presents it: `[2, 3000, revision]`. */
export type WaWebVersion = [number, number, number];

/**
 * The close code WhatsApp gives a client whose WhatsApp Web version it no
 * longer accepts ("Connection Failure"). Not one of Baileys' named reasons.
 *
 * ── WHY IT MATTERS ──────────────────────────────────────────────────────────
 * Baileys sends the version built into the release it ships with. Once
 * WhatsApp retires that version, EVERY socket is refused with 405 — a stored
 * session and a fresh pairing alike — so no QR can ever be offered, and the
 * service looked like it had a broken session (December 2026: "the pairing
 * connection dropped (405)"). The remedy is the current version, which is
 * read again after every 405.
 */
const VERSION_REJECTED = 405;

let loadedBaileys: Baileys | null = null;

async function resolveBaileys(): Promise<Baileys> {
  loadedBaileys ??= (await import("@whiskeysockets/baileys")) as unknown as Baileys;

  return loadedBaileys;
}

export interface ConnectionEvents {
  /** Called on every transition, for logging. Never receives credentials. */
  onStatusChange?: (status: WhatsAppStatus, detail: string | null) => void;
  /** The WhatsApp Web version sockets will present; null for Baileys' built-in one. */
  onVersion?: (version: string | null) => void;
}

/** Seams for the tests, which drive the lifecycle without a real socket. */
export interface ConnectionDependencies {
  /** Creates a socket. Defaults to Baileys. */
  readonly createSocket?: typeof makeWASocket;
  /** Loads and persists the auth state. Defaults to Baileys. */
  readonly loadAuthState?: typeof useMultiFileAuthState;
  /** Schedules the reconnect. Defaults to `setTimeout`. */
  readonly schedule?: (run: () => void, delayMs: number) => NodeJS.Timeout;
  readonly cancel?: (timer: NodeJS.Timeout) => void;
  /**
   * The current WhatsApp Web version, or null to let Baileys use its own.
   * Defaults to Baileys' `fetchLatestWaWebVersion`; the tests supply their own.
   */
  readonly resolveVersion?: () => Promise<WaWebVersion | null>;
}

/**
 * A connection that manages itself: it opens, it recovers, and it says what it
 * is doing.
 *
 * Returns as soon as the auth state is loaded — the socket comes up in the
 * background. That matters: the HTTP interface must be answering `/status` long
 * before WhatsApp is ready, because reading the status is how an operator finds
 * out that pairing is needed at all.
 */
export async function createBaileysConnection(
  sessionDirectory: string,
  events: ConnectionEvents = {},
  dependencies: ConnectionDependencies = {},
): Promise<WhatsAppConnection> {
  // Only reached when a caller did not supply its own, which in practice means
  // production. The tests inject both and never load the library.
  const needsBaileys =
    !dependencies.createSocket || !dependencies.loadAuthState;
  const baileys = needsBaileys ? await resolveBaileys() : null;

  const createSocket = dependencies.createSocket ?? baileys!.default;
  const loadAuthState =
    dependencies.loadAuthState ?? baileys!.useMultiFileAuthState;
  const schedule = dependencies.schedule ?? setTimeout;
  const cancel = dependencies.cancel ?? clearTimeout;
  // Without the library (a test's own sockets) nothing is fetched: null keeps
  // the socket's own default.
  const resolveVersion =
    dependencies.resolveVersion ??
    (baileys ? () => latestWaWebVersion(baileys) : () => Promise.resolve(null));

  await mkdir(sessionDirectory, { recursive: true });

  let auth = await loadAuthState(sessionDirectory);

  /**
   * The WhatsApp Web version every socket presents; null means Baileys' own.
   * Read once before the first socket, and again after a 405 — never per
   * status read, and never in a way that opens a socket itself.
   */
  let waVersion: WaWebVersion | null = await readVersion();
  let versionRefresh: Promise<void> | null = null;

  async function readVersion(): Promise<WaWebVersion | null> {
    try {
      const version = await resolveVersion();

      events.onVersion?.(version ? version.join(".") : null);

      return version;
    } catch {
      // Unreachable or unreadable: Baileys' built-in version is still tried.
      return null;
    }
  }

  /** One refresh at a time; the next socket opens with whatever it found. */
  function refreshVersion(): void {
    versionRefresh ??= readVersion().then((version) => {
      waVersion = version ?? waVersion;
      versionRefresh = null;
    });
  }
  let credentials = createCredentialWriter(() => auth.saveCreds(), {
    onError: (errorName) =>
      report(WhatsAppStatus.ERROR, `the session could not be saved (${errorName})`),
  });

  let socket: WASocket | null = null;
  let status: WhatsAppStatus = WhatsAppStatus.CONNECTING;
  let pendingQr: string | null = null;
  /** The reason the last report gave — published as `statusDetail`, never acted on. */
  let lastDetail: string | null = null;
  let shuttingDown = false;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let consecutiveFailures = 0;

  /**
   * The automatic reconnects of the CURRENT interruption, 0 when none is
   * running. Unbounded: past `RECONNECT_WARNING_AFTER_ATTEMPTS` the status
   * becomes ERROR, but reconnecting never stops on a count.
   *
   * Separate from `consecutiveFailures`, which paces the backoff and is shared
   * with retries of a fresh pairing. Only a scheduled reconnect after an
   * ordinary drop counts here — never a status read, a QR rotation or a
   * pairing socket — and each closed socket is counted once (`closeHandled`).
   * Reset by a successful open and by a genuine new pairing.
   */
  let reconnectAttempts = 0;

  /** Whether this interruption has outlasted the warning threshold. */
  function reconnectFailing(): boolean {
    return reconnectAttempts > RECONNECT_WARNING_AFTER_ATTEMPTS;
  }

  /**
   * Which socket is current.
   *
   * Incremented every time a socket is created or abandoned, so a late event
   * from a previous socket can be recognised and dropped.
   */
  let generation = 0;

  function report(next: WhatsAppStatus, detail: string | null): void {
    // The latest reason is kept even when the status stays the same, so the
    // published detail follows the ladder (the code, the next delay) without
    // writing a log line per tick.
    lastDetail = detail;

    // Only transitions are announced, so a reconnect ladder produces one line
    // per state change rather than a line per tick.
    if (status === next) {
      return;
    }

    status = next;
    events.onStatusChange?.(next, detail);
  }

  function cancelReconnect(): void {
    if (reconnectTimer) {
      cancel(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function open(): void {
    if (shuttingDown) {
      return;
    }

    cancelReconnect();

    /*
     * Any QR the previous socket issued died with it: its ref has been spent,
     * and scanning it now does nothing. Dropping it here is also what lets
     * `handleClose` tell an expired pairing window from a network timeout —
     * both close with 408, and only the former leaves a code behind.
     */
    pendingQr = null;

    const thisGeneration = ++generation;

    /*
     * PAIRING_REQUIRED is not downgraded to CONNECTING here.
     *
     * After an invalid session is cleared, a socket is opened purely to obtain
     * a fresh QR. Announcing CONNECTING for that half-second would take the
     * pairing notice off the operator's screen and put it back moments later,
     * and the thing they need to know has not changed: somebody has to scan.
     *
     * A failing interruption keeps its ERROR for the same reason: every retry
     * would otherwise blink it to CONNECTING for the length of the attempt and
     * write two log lines every half minute for as long as the outage lasts.
     */
    if (status !== WhatsAppStatus.PAIRING_REQUIRED && !reconnectFailing()) {
      report(WhatsAppStatus.CONNECTING, "opening a connection");
    }

    socket = createSocket({
      auth: auth.state,
      logger: SILENT_LOGGER,
      // The version WhatsApp currently accepts — see VERSION_REJECTED.
      ...(waVersion ? { version: waVersion } : {}),
      // The pairing flow is an authenticated HTTP endpoint, never a line in a
      // container log that anyone with daemon access can read.
      printQRInTerminal: false,
      markOnlineOnConnect: false,
    });

    socket.ev.on("creds.update", () => {
      // Queued and serialised — see `credential-writer.ts` for why a bare
      // `void saveCreds()` loses sessions.
      credentials.save();
    });

    /*
     * A socket closes once. A repeated close event from the same socket must
     * neither schedule a second reconnect nor count as a second failed attempt.
     */
    let closeHandled = false;

    socket.ev.on("connection.update", (update) => {
      // A socket that has been superseded still emits. Its events describe a
      // connection nobody is using, and acting on them is what produces two
      // live sockets.
      if (thisGeneration !== generation) {
        return;
      }

      if (update.connection === "close") {
        if (closeHandled) {
          return;
        }

        closeHandled = true;
      }

      if (update.qr) {
        handleQr(update.qr);
      }

      if (update.connection === "open") {
        handleOpen();
      }

      if (update.connection === "close") {
        const error = update.lastDisconnect?.error;

        handleClose(statusCodeOf(error), closeLabelOf(error));
      }
    });
  }

  /**
   * A QR code means WhatsApp does not recognise the credentials we presented.
   *
   * It is therefore the one signal that genuinely implies pairing — a socket
   * carrying a valid session is never offered one. This is deliberately the
   * ONLY place a transient disconnect could be mistaken for a pairing problem,
   * and it cannot be: no QR is emitted while the stored session works.
   */
  function handleQr(qr: string): void {
    pendingQr = qr;
    report(
      WhatsAppStatus.PAIRING_REQUIRED,
      "no valid session — a QR code is waiting to be scanned",
    );
  }

  function handleOpen(): void {
    pendingQr = null;
    // Reset here, not on the attempt: a link that drops once an hour should
    // always retry after one second rather than inheriting yesterday's ladder.
    consecutiveFailures = 0;
    // A later interruption is counted from the start again.
    reconnectAttempts = 0;
    report(WhatsAppStatus.CONNECTED, null);
  }

  /**
   * What a dropped socket means — decided by `decideAfterClose`, never by the
   * mere fact that the socket closed.
   */
  function handleClose(statusCode: number | null, closeLabel: string): void {
    // Read before anything resets it: a code still on offer is what marks this
    // socket as one that reached pairing and ran out of QR refs.
    const qrOffered = pendingQr !== null;

    socket = null;

    if (shuttingDown) {
      return;
    }

    // Refused for its version: the next socket asks with the current one.
    if (statusCode === VERSION_REJECTED) {
      refreshVersion();
    }

    switch (decideAfterClose(statusCode, { qrOffered })) {
      case CloseAction.RECONNECT_NOW:
        // Part of the login handshake rather than a failure, so it does not
        // count against the backoff and does not wait.
        report(WhatsAppStatus.CONNECTING, "completing the login");
        open();

        return;

      case CloseAction.PAIRING_EXPIRED:
        /*
         * The codes ran out, not the connection. Reopening at once is the whole
         * point: it replaces a thirty-second blank screen with the next QR.
         *
         * The status is deliberately left at PAIRING_REQUIRED — somebody still
         * has to scan, and that has not changed — so this rotates quietly
         * instead of writing three log lines every two and a half minutes.
         */
        open();

        return;

      case CloseAction.PAIRING_REQUIRED:
        void startFreshPairing(`WhatsApp reported the session invalid (${statusCode})`);

        return;

      case CloseAction.RECONNECT:
      default:
        scheduleReconnect(closeLabel);
    }
  }

  /**
   * Takes the next step on the backoff ladder and counts it as a failure.
   *
   * Separate from arming the timer because the two callers announce themselves
   * differently — a dropped connection and a session that could not be cleared
   * are not the same event — but they must share one ladder, or a failure in
   * one would not slow the other down.
   */
  function nextBackoffMs(): number {
    const delayMs = backoffDelayMs(consecutiveFailures);

    consecutiveFailures += 1;

    return delayMs;
  }

  /** Arms the one retry timer, replacing whatever was armed before. */
  function armRetry(delayMs: number, attempt: () => void): void {
    cancelReconnect();
    reconnectTimer = schedule(() => {
      reconnectTimer = null;
      attempt();
    }, delayMs);
  }

  function scheduleReconnect(closeLabel: string): void {
    /*
     * A socket opened only to obtain a QR is not a reconnect: there is no
     * session to recover. Its drop retries on the backoff, stays
     * PAIRING_REQUIRED — the operator still has to scan — and is not counted.
     */
    if (status === WhatsAppStatus.PAIRING_REQUIRED) {
      const delayMs = nextBackoffMs();

      report(
        WhatsAppStatus.PAIRING_REQUIRED,
        `the pairing connection dropped (${closeLabel}); a new QR code in ${Math.round(delayMs / 1000)}s`,
      );
      armRetry(delayMs, open);

      return;
    }

    reconnectAttempts += 1;

    const delayMs = nextBackoffMs();
    const seconds = Math.round(delayMs / 1000);

    /*
     * Past the warning threshold the interruption is reported as a failure, so
     * an operator can see something is wrong — and NOTHING else changes. The
     * session is kept and the next attempt is armed on the capped backoff,
     * because a drop that WhatsApp did not call a logout is an outage, and an
     * outage ends by itself. Clearing the session here is what used to cost a
     * valid pairing after every outage longer than a minute.
     */
    if (reconnectFailing()) {
      report(
        WhatsAppStatus.ERROR,
        `${reconnectAttempts - 1} reconnect attempts failed (${closeLabel}); the session is kept — attempt ${reconnectAttempts} in ${seconds}s`,
      );
    } else {
      report(
        WhatsAppStatus.DISCONNECTED,
        `the connection dropped (${closeLabel}); reconnect attempt ${reconnectAttempts}/${RECONNECT_WARNING_AFTER_ATTEMPTS} in ${seconds}s`,
      );
    }

    armRetry(delayMs, open);
  }

  /**
   * The ONE path that deletes the session.
   *
   * Reached only when WhatsApp has said the credentials are dead — a logout
   * from the phone, an unreadable session, a multi-device mismatch. Keeping the
   * dead files would be worse than useless: Baileys would present them, be
   * refused again, and no QR would ever appear.
   *
   * The auth state is reloaded from the now-empty directory and a fresh socket
   * is opened, which is what makes the new QR appear WITHOUT anybody having to
   * restart the container.
   */
  /**
   * Empties the session directory WITHOUT removing the directory itself.
   *
   * ── WHY NOT `rm(sessionDirectory, { recursive: true })` ────────────────────
   * That is what this used to do, and in production it never once succeeded.
   * `/app/session` is a Docker VOLUME mounted at that exact path, and a
   * recursive remove finishes by unlinking the directory it was given. Removing
   * a mount point is refused by the kernel:
   *
   *     EBUSY: resource busy or locked, rmdir '/app/session'
   *
   * Reproduced in a disposable container: the call throws, the credentials
   * survive untouched, and `error.name` is plainly `Error` — which is exactly
   * what the log said, and exactly why it explained nothing. It is not a
   * permission problem: it fails the same way as root.
   *
   * The consequence was the whole outage. A session WhatsApp had already
   * invalidated could never be cleared, so a fresh socket was never opened, no
   * QR was ever produced, and the only visible symptom was an unexplained
   * ERROR.
   *
   * Removing the CONTENTS leaves the mount point alone and works identically on
   * an ordinary directory, which is what every test and every local run uses.
   * `force` still swallows a file that vanishes between the listing and the
   * removal — a concurrent save losing the race is not an error here.
   */
  async function clearSessionContents(): Promise<void> {
    // `recursive` covers the directory not existing at all: a first run, or a
    // volume that was replaced while the service was stopped.
    await mkdir(sessionDirectory, { recursive: true });

    const entries = await readdir(sessionDirectory);

    await Promise.all(
      entries.map((entry) =>
        rm(join(sessionDirectory, entry), { recursive: true, force: true }),
      ),
    );
  }

  /**
   * True while a fresh pairing is clearing the session. A second one started
   * meanwhile — a double click on "re-link", or a logout arriving during a
   * manual reset — would open a second socket beside the first.
   */
  let freshPairingRunning = false;

  async function startFreshPairing(reason: string): Promise<void> {
    if (freshPairingRunning) {
      return;
    }

    freshPairingRunning = true;

    try {
      await clearSessionAndReopen(reason);
    } finally {
      freshPairingRunning = false;
    }
  }

  async function clearSessionAndReopen(reason: string): Promise<void> {
    // The stored session is dead, so there is nothing left to reconnect: any
    // armed attempt is dropped and the interruption is no longer counted.
    cancelReconnect();
    reconnectAttempts = 0;
    pendingQr = null;
    report(
      WhatsAppStatus.PAIRING_REQUIRED,
      `${reason}; a new pairing is needed`,
    );

    let stage: FreshPairingStage = "flushing the pending save";

    try {
      // Wait for any in-flight write, so a save cannot recreate what is about
      // to be removed.
      await credentials.flush();

      stage = "clearing the session directory";
      await clearSessionContents();

      stage = "reloading the empty auth state";
      auth = await loadAuthState(sessionDirectory);
      credentials = createCredentialWriter(() => auth.saveCreds(), {
        onError: (errorName) =>
          report(
            WhatsAppStatus.ERROR,
            `the session could not be saved (${errorName})`,
          ),
      });
    } catch (error: unknown) {
      /*
       * The stage is named because the four steps fail for entirely different
       * reasons and used to produce one indistinguishable sentence — a reload
       * failure was reported as a failure to clear.
       *
       * The `code` is included because on a filesystem error it is the whole
       * diagnosis: EACCES is a permission problem, EROFS a read-only mount,
       * EBUSY the mount point itself. `name` alone was "Error" for every one of
       * them. The MESSAGE is still withheld — it can carry a path or a URL.
       */
      /*
       * Retried rather than given up on, and retried as THIS operation rather
       * than as a plain reconnect.
       *
       * The distinction matters: WhatsApp has said these credentials are dead,
       * so the dead files are still on disk. Opening a socket would present
       * them, be refused, and arrive back here — while a filesystem that was
       * briefly full or briefly read-only recovers on its own. So the ladder
       * carries the same operation forward, and the stage and errno are
       * reported on every attempt rather than only on the first.
       */
      const delayMs = nextBackoffMs();

      report(
        WhatsAppStatus.ERROR,
        `${stage} failed (${describeFailure(error)}); retrying in ${Math.round(delayMs / 1000)}s`,
      );

      armRetry(delayMs, () => void startFreshPairing(reason));

      return;
    }

    consecutiveFailures = 0;
    open();
  }

  open();

  return {
    status: () => status,

    /**
     * The QR, and only while pairing is genuinely required.
     *
     * Guarded by the status rather than by whether a string happens to be held,
     * so a stale code from an earlier pairing can never be shown during an
     * ordinary reconnect.
     */
    pendingQrCode: () =>
      status === WhatsAppStatus.PAIRING_REQUIRED ? pendingQr : null,

    statusDetail: () => (status === WhatsAppStatus.CONNECTED ? null : lastDetail),

    /*
     * Capped at the threshold on the wire: past it the screen says the
     * reconnects keep failing, and the running count would only be noise.
     */
    reconnectProgress: (): ReconnectProgress | null => {
      if (
        reconnectAttempts === 0 ||
        status === WhatsAppStatus.CONNECTED ||
        status === WhatsAppStatus.PAIRING_REQUIRED
      ) {
        return null;
      }

      return reconnectFailing()
        ? { attempt: RECONNECT_WARNING_AFTER_ATTEMPTS, maxAttempts: RECONNECT_WARNING_AFTER_ATTEMPTS, exhausted: true }
        : { attempt: reconnectAttempts, maxAttempts: RECONNECT_WARNING_AFTER_ATTEMPTS, exhausted: false };
    },

    /**
     * The one path by which a PERSON discards the session.
     *
     * The automatic rules clear it only when WhatsApp says it is dead (401,
     * 411). Everything else is retried, which is right for an outage but leaves
     * no way out of a session that is broken in a way WhatsApp does not name —
     * except this one, on an administrator's explicit request.
     *
     * The current socket is retired first (generation advanced, then ended), so
     * its close event cannot start a reconnect of its own beside the pairing
     * socket. `logout()` is still not called: the device stays listed on the
     * phone until somebody removes it there, which is harmless, while a logout
     * on a half-open socket can hang.
     */
    async resetPairing(): Promise<void> {
      if (shuttingDown) {
        return;
      }

      generation += 1;
      socket?.end(undefined);
      socket = null;

      await startFreshPairing("an administrator asked for a new pairing");
    },

    async sendDocument(request: SendDocumentRequest): Promise<void> {
      /*
       * Checked before the send rather than after it fails. A message handed to
       * a closed socket can sit in Baileys' queue and resolve later, and TRANO
       * would report a delivery that never happened.
       *
       * Nothing is queued and nothing is retried after a reconnect: an operator
       * who was told a send failed will press the button again, and a message
       * that arrived by itself an hour later would be a surprise.
       */
      if (!socket || status !== WhatsAppStatus.CONNECTED) {
        throw new WhatsAppUnavailableError(status);
      }

      await socket.sendMessage(toJid(request.phoneNumber), {
        document: request.content,
        mimetype: "application/pdf",
        fileName: request.filename,
        caption: request.caption,
      });
    },

    /**
     * Stops cleanly WITHOUT touching the session.
     *
     * The order matters. Reconnects are stopped first and the generation is
     * advanced, so the socket's own close event cannot start a new attempt on
     * the way out. Then the last credential write is awaited — a write lost to
     * `process.exit` is the other way a session dies overnight.
     */
    async close(): Promise<void> {
      shuttingDown = true;
      generation += 1;

      cancelReconnect();

      socket?.end(undefined);
      socket = null;

      await credentials.flush();
    },
  };
}

/**
 * The four steps of starting a fresh pairing, named so a failure says which.
 *
 * They fail for unrelated reasons — a stuck write, a filesystem the process may
 * not empty, a session Baileys cannot read back — and one shared sentence made
 * every one of them look like the same problem.
 */
type FreshPairingStage =
  | "flushing the pending save"
  | "clearing the session directory"
  | "reloading the empty auth state";

/**
 * A failure in the terms that identify it, and nothing more.
 *
 * `code` is what actually distinguishes one filesystem failure from another —
 * EACCES, EROFS, EBUSY, ENOSPC — while `name` is `Error` for all of them. The
 * message and the stack are deliberately left out: they carry paths, and this
 * string is published on the status endpoint.
 */
function describeFailure(error: unknown): string {
  if (!(error instanceof Error)) {
    return "UnknownError";
  }

  const code = (error as NodeJS.ErrnoException).code;

  return code ? `${error.name}: ${code}` : error.name;
}

/**
 * The WhatsApp Web version WhatsApp currently serves, through Baileys' own
 * helper — which falls back to the built-in version when the page cannot be
 * read. Only the version leaves this function.
 */
async function latestWaWebVersion(baileys: Baileys): Promise<WaWebVersion | null> {
  const { version } = await baileys.fetchLatestWaWebVersion();

  return version;
}

/** The longest close reason passed on; Baileys' own reasons are a few words. */
const MAX_CLOSE_REASON_LENGTH = 80;

/**
 * The close as an operator should read it: the code, and Baileys' own reason
 * beside it — e.g. `500: Stream Errored (xml-not-well-formed)`.
 *
 * The code alone hid the cause: Baileys reports every stream error it does not
 * recognise as 500, and only the reason says which one WhatsApp sent. Its
 * reason is taken only from a Boom error (one carrying a status code), whose
 * messages Baileys writes itself; a plain network error contributes nothing
 * but "network", because its message can carry an address. Characters outside
 * a short safe set are dropped, since the line is published on `/pairing`.
 */
function closeLabelOf(error: unknown): string {
  const statusCode = statusCodeOf(error);

  if (statusCode === null) {
    return "network";
  }

  const message = (error as { message?: unknown }).message;
  const reason =
    typeof message === "string"
      ? message.replace(/[^A-Za-z0-9 ()_:.-]/g, "").trim().slice(0, MAX_CLOSE_REASON_LENGTH)
      : "";

  return reason === "" ? String(statusCode) : `${statusCode}: ${reason}`;
}

/** The disconnect code Baileys wraps in a Boom error, when there is one. */
function statusCodeOf(error: unknown): number | null {
  const output = (error as { output?: { statusCode?: number } } | undefined)
    ?.output;

  return typeof output?.statusCode === "number" ? output.statusCode : null;
}
