import { ConfigService } from "@nestjs/config";

import { AppLoggerService } from "../logger/app-logger.service";
import { HttpWhatsAppSender } from "./http-whatsapp-sender";
import { DisabledWhatsAppSender } from "./disabled-whatsapp-sender";
import { WhatsAppStatus } from "./whatsapp-sender";

/**
 * The bridge between the browser and the internal WhatsApp service.
 *
 * ── WHY A BRIDGE EXISTS AT ALL ──────────────────────────────────────────────
 * The delivery service publishes no port and sits on an internal Docker
 * network, because the pairing code links a phone to this company's WhatsApp
 * account — a code reachable from the internet would let a stranger link
 * theirs. A browser therefore cannot reach `whatsapp:3200`, and must not be
 * able to. The backend calls it from inside the network, and the existing
 * authenticated session is what stands in front.
 *
 * These tests fix the shape of that relay: what is forwarded, what is refused,
 * and above all what is NEVER allowed through.
 */
const SERVICE_URL = "http://whatsapp:3200";
const SERVICE_TOKEN = "internal-service-token-long-enough";

function buildSender() {
  const configService = {
    getOrThrow: jest.fn((key: string) =>
      key === "WHATSAPP_SERVICE_URL" ? SERVICE_URL : SERVICE_TOKEN,
    ),
  } as unknown as ConfigService;

  const logger = {
    setContext: jest.fn(),
    log: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };

  return {
    sender: new HttpWhatsAppSender(
      configService,
      logger as unknown as AppLoggerService,
    ),
    logger,
  };
}

/** Answers as the internal service would, and records how it was called. */
function mockService(status: number, body: unknown) {
  const fetchMock = jest.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });

  global.fetch = fetchMock as unknown as typeof fetch;

  return fetchMock;
}

describe("relaying the WhatsApp pairing state", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("how the internal service is called", () => {
    it("asks the configured internal service for /pairing", async () => {
      const fetchMock = mockService(200, {
        status: WhatsAppStatus.PAIRING_REQUIRED,
        qr: "wa-code",
      });
      const { sender } = buildSender();

      await sender.pairing();

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toBe("http://whatsapp:3200/pairing");
    });

    /** The service refuses anything without it, and it is never logged. */
    it("presents the shared service token", async () => {
      const fetchMock = mockService(200, {
        status: WhatsAppStatus.CONNECTED,
        qr: null,
      });
      const { sender, logger } = buildSender();

      await sender.pairing();

      expect(fetchMock.mock.calls[0][1].headers).toMatchObject({
        authorization: `Bearer ${SERVICE_TOKEN}`,
      });
      expect(JSON.stringify(logger.log.mock.calls)).not.toContain(SERVICE_TOKEN);
      expect(JSON.stringify(logger.error.mock.calls)).not.toContain(
        SERVICE_TOKEN,
      );
    });
  });

  describe("what crosses the boundary", () => {
    it("relays the status and the code while pairing is required", async () => {
      mockService(200, {
        status: WhatsAppStatus.PAIRING_REQUIRED,
        qr: "wa-code",
      });
      const { sender } = buildSender();

      await expect(sender.pairing()).resolves.toEqual({
        status: WhatsAppStatus.PAIRING_REQUIRED,
        qr: "wa-code",
        detail: null,
        reconnect: null,
      });
    });

    /**
     * The response is rebuilt field by field rather than forwarded, so a field
     * the service adds later cannot leak through by default. This is the test
     * that would fail if somebody replaced the mapping with a spread.
     */
    it("passes nothing but the status, the code and the reason", async () => {
      mockService(200, {
        status: WhatsAppStatus.PAIRING_REQUIRED,
        qr: "wa-code",
        creds: { noiseKey: "SECRET-KEY-MATERIAL" },
        sessionDirectory: "/app/session",
        phoneNumber: "+32470112233",
        me: { id: "32470112233@s.whatsapp.net" },
      });
      const { sender } = buildSender();

      const relayed = await sender.pairing();

      expect(Object.keys(relayed).sort()).toEqual(["detail", "qr", "reconnect", "status"]);

      const serialised = JSON.stringify(relayed);

      expect(serialised).not.toContain("SECRET-KEY-MATERIAL");
      expect(serialised).not.toContain("/app/session");
      expect(serialised).not.toContain("32470112233");
    });

    /**
     * A code shown during an ordinary reconnect would tell an operator to fetch
     * their phone when waiting a few seconds is all that is needed. The service
     * already guards this; the backend checks it again.
     */
    it.each([
      WhatsAppStatus.CONNECTED,
      WhatsAppStatus.CONNECTING,
      WhatsAppStatus.DISCONNECTED,
      WhatsAppStatus.ERROR,
    ])("withholds a stale code while %s", async (status) => {
      mockService(200, { status, qr: "stale-code" });
      const { sender } = buildSender();

      await expect(sender.pairing()).resolves.toMatchObject({ status, qr: null });
    });

    it("treats an empty code as no code", async () => {
      mockService(200, { status: WhatsAppStatus.PAIRING_REQUIRED, qr: "" });
      const { sender } = buildSender();

      expect((await sender.pairing()).qr).toBeNull();
    });

    it("treats an unrecognised status as an error, never as connected", async () => {
      mockService(200, { status: "SOMETHING_NEW", qr: "wa-code" });
      const { sender } = buildSender();

      await expect(sender.pairing()).resolves.toEqual({
        status: WhatsAppStatus.ERROR,
        qr: null,
        detail: null,
        reconnect: null,
      });
    });
  });

  /*
   * Why the service is reconnecting (December 2026): its own sentence, so an
   * operator sees which close keeps it there. One short line, never more.
   */
  describe("the reason the service gives", () => {
    it("is relayed while the service is not connected", async () => {
      mockService(200, {
        status: WhatsAppStatus.DISCONNECTED,
        qr: null,
        detail: "the connection dropped (440); retrying in 30s",
        reconnect: null,
      });
      const { sender } = buildSender();

      await expect(sender.pairing()).resolves.toEqual({
        status: WhatsAppStatus.DISCONNECTED,
        qr: null,
        detail: "the connection dropped (440); retrying in 30s",
        reconnect: null,
      });
    });

    it("is withheld while connected", async () => {
      mockService(200, { status: WhatsAppStatus.CONNECTED, qr: null, detail: "stale reason" });
      const { sender } = buildSender();

      expect((await sender.pairing()).detail).toBeNull();
    });

    it("is one bounded line: control characters become spaces, the length is capped", async () => {
      mockService(200, {
        status: WhatsAppStatus.ERROR,
        qr: null,
        detail: "first line" + String.fromCharCode(10) + "second" + String.fromCharCode(0) + "x".repeat(400),
      });
      const { sender } = buildSender();
      const { detail } = await sender.pairing();

      expect(detail).toMatch(/^first line second x+$/);
      expect(detail!.length).toBe(200);
    });

    it.each([42, {}, "", "   "])("is null for a reason that is not text: %p", async (value) => {
      mockService(200, { status: WhatsAppStatus.DISCONNECTED, qr: null, detail: value });
      const { sender } = buildSender();

      expect((await sender.pairing()).detail).toBeNull();
    });
  });

  /*
   * December 2026: five failed reconnects turn the status into a warning
   * (ERROR); reconnecting continues and the session is kept — no new pairing.
   */
  describe("the reconnect progress the service gives", () => {
    it("is relayed while reconnecting, field by field", async () => {
      mockService(200, {
        status: WhatsAppStatus.DISCONNECTED,
        qr: null,
        detail: "the connection dropped (405); reconnect attempt 3/5 in 5s",
        reconnect: { attempt: 3, maxAttempts: 5, exhausted: false, extra: "dropped" },
      });
      const { sender } = buildSender();

      expect((await sender.pairing()).reconnect).toEqual({ attempt: 3, maxAttempts: 5, exhausted: false });
    });

    it("is relayed with the failure once five attempts failed — and no QR, because the session is kept", async () => {
      mockService(200, {
        status: WhatsAppStatus.ERROR,
        qr: "a-stale-code",
        detail: "5 reconnect attempts failed (405); the session is kept — attempt 6 in 30s",
        reconnect: { attempt: 5, maxAttempts: 5, exhausted: true },
      });
      const { sender } = buildSender();

      await expect(sender.pairing()).resolves.toEqual({
        status: WhatsAppStatus.ERROR,
        qr: null,
        detail: "5 reconnect attempts failed (405); the session is kept — attempt 6 in 30s",
        reconnect: { attempt: 5, maxAttempts: 5, exhausted: true },
      });
    });

    it.each([
      ["not an object", "3/5"],
      ["a fraction", { attempt: 2.5, maxAttempts: 5, exhausted: false }],
      ["beyond its maximum", { attempt: 6, maxAttempts: 5, exhausted: false }],
      ["zero", { attempt: 0, maxAttempts: 5, exhausted: false }],
      ["without its flag", { attempt: 1, maxAttempts: 5 }],
    ])("is null for a value that is %s", async (_name, reconnect) => {
      mockService(200, { status: WhatsAppStatus.DISCONNECTED, qr: null, detail: null, reconnect });
      const { sender } = buildSender();

      expect((await sender.pairing()).reconnect).toBeNull();
    });

    it("is withheld while connected", async () => {
      mockService(200, { status: WhatsAppStatus.CONNECTED, qr: null, reconnect: { attempt: 1, maxAttempts: 5, exhausted: false } });
      const { sender } = buildSender();

      expect((await sender.pairing()).reconnect).toBeNull();
    });
  });

  describe("when the internal service cannot be reached", () => {
    it("reports an error rather than throwing at the controller", async () => {
      global.fetch = jest
        .fn()
        .mockRejectedValue(new Error("getaddrinfo ENOTFOUND whatsapp")) as never;
      const { sender } = buildSender();

      await expect(sender.pairing()).resolves.toEqual({
        status: WhatsAppStatus.ERROR,
        qr: null,
        detail: null,
        reconnect: null,
      });
    });

    /** A DNS error's message carries the internal hostname. Only the type. */
    it("logs the failure type and never the internal address", async () => {
      global.fetch = jest
        .fn()
        .mockRejectedValue(new Error("getaddrinfo ENOTFOUND whatsapp")) as never;
      const { sender, logger } = buildSender();

      await sender.pairing();

      expect(logger.error).toHaveBeenCalled();
      expect(JSON.stringify(logger.error.mock.calls)).not.toContain("ENOTFOUND");
      expect(JSON.stringify(logger.error.mock.calls)).not.toContain(
        "whatsapp:3200",
      );
    });

    it("reports an error when the service refuses the token", async () => {
      mockService(401, { error: "Unauthorised." });
      const { sender } = buildSender();

      await expect(sender.pairing()).resolves.toEqual({
        status: WhatsAppStatus.ERROR,
        qr: null,
        detail: null,
        reconnect: null,
      });
    });
  });

  describe("asking for a new pairing", () => {
    it("POSTs to the internal /pairing/reset with the service token", async () => {
      const fetchMock = mockService(200, { status: WhatsAppStatus.PAIRING_REQUIRED });
      const { sender } = buildSender();

      await expect(sender.resetPairing()).resolves.toBe(true);

      expect(fetchMock.mock.calls[0][0]).toBe("http://whatsapp:3200/pairing/reset");
      expect(fetchMock.mock.calls[0][1]).toMatchObject({
        method: "POST",
        headers: { authorization: `Bearer ${SERVICE_TOKEN}` },
      });
    });

    it("reports a refusal as not done, and logs it", async () => {
      mockService(401, { error: "Unauthorised." });
      const { sender, logger } = buildSender();

      await expect(sender.resetPairing()).resolves.toBe(false);
      expect(logger.error).toHaveBeenCalled();
    });

    it("reports an unreachable service as not done, without the internal address", async () => {
      global.fetch = jest
        .fn()
        .mockRejectedValue(new Error("getaddrinfo ENOTFOUND whatsapp")) as never;
      const { sender, logger } = buildSender();

      await expect(sender.resetPairing()).resolves.toBe(false);
      expect(JSON.stringify(logger.error.mock.calls)).not.toContain("ENOTFOUND");
    });

    it("is never done when WhatsApp is switched off", async () => {
      await expect(new DisabledWhatsAppSender().resetPairing()).resolves.toBe(false);
    });
  });

  /** A deployment with WhatsApp switched off has nothing to pair against. */
  it("reports DISABLED and no code when WhatsApp is switched off", async () => {
    await expect(new DisabledWhatsAppSender().pairing()).resolves.toEqual({
      status: WhatsAppStatus.DISABLED,
      qr: null,
      detail: null,
      reconnect: null,
    });
  });
});
