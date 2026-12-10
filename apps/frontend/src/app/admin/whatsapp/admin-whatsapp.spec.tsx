import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import Page from "./page";
import { ApiError, request } from "@/lib/api/client";
import { LanguageProvider } from "@/lib/i18n/language-provider";
import { ThemeProvider } from "@/lib/theme/theme-provider";

jest.mock("@/lib/api/client", () => ({
  ...jest.requireActual("@/lib/api/client"),
  request: jest.fn(),
}));

const requestMock = request as jest.MockedFunction<typeof request>;

/**
 * Admin → WhatsApp, the pairing screen.
 *
 * ── WHAT THESE TESTS DEFEND ─────────────────────────────────────────────────
 * That the QR appears for exactly ONE status and never for a transient
 * disconnect; that it disappears by itself once the account is linked, without
 * a browser refresh; and that polling stops when the page goes away. The last
 * one is not cosmetic — an interval that outlives its component keeps calling a
 * protected endpoint forever, on every page the operator visits afterwards.
 *
 * The page is rendered for real. Only the API client is replaced.
 */
const PAIRING_PATH = "/api/v1/whatsapp/pairing";

function renderPage({
  language,
  theme,
}: { language?: "nl" | "tr"; theme?: "light" | "dark" } = {}) {
  if (language) {
    window.localStorage.setItem("tms.language", language);
  }

  if (theme) {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }

  return render(
    <ThemeProvider>
      <LanguageProvider>
        <Page />
      </LanguageProvider>
    </ThemeProvider>,
  );
}

/** Answers the pairing endpoint, and nothing else. */
function respond(...answers: { status: string; qr: string | null; detail?: string | null }[]): void {
  let call = 0;

  requestMock.mockImplementation((...args: unknown[]) => {
    const [path] = args as [string];

    if (path !== PAIRING_PATH) {
      return Promise.reject(new Error(`unexpected path ${path}`));
    }

    const answer = answers[Math.min(call, answers.length - 1)];
    call += 1;

    return Promise.resolve(answer as never);
  });
}

function qr(): HTMLElement | null {
  return screen.queryByTestId("whatsapp-qr");
}

/**
 * The status line as a whole.
 *
 * Queried as an element rather than by its text: the line carries a coloured
 * dot beside the words, so the sentence is split across two nodes and a text
 * query matches neither of them.
 */
function status(): Promise<HTMLElement> {
  return screen.findByTestId("whatsapp-status");
}

function pairingCalls(): number {
  return requestMock.mock.calls.filter(([path]) => path === PAIRING_PATH).length;
}

beforeEach(() => {
  jest.useRealTimers();
  requestMock.mockReset();
  window.localStorage.clear();
  document.documentElement.classList.remove("dark");
});

describe("the status the page shows", () => {
  it.each([
    ["CONNECTED", "Verbonden"],
    ["CONNECTING", "Verbinden…"],
    ["DISCONNECTED", "Opnieuw verbinden — de verbinding is tijdelijk onderbroken"],
    ["PAIRING_REQUIRED", "Koppeling vereist — scan QR-code"],
    ["ERROR", "Storing — WhatsApp is niet bereikbaar"],
    ["DISABLED", "WhatsApp staat uit in deze omgeving"],
  ])("says %s in the operator's own words", async (state, sentence) => {
    respond({ status: state, qr: state === "PAIRING_REQUIRED" ? "code" : null });
    renderPage();

    expect(await status()).toHaveTextContent(sentence);
  });

  it("reassures the operator when the account is linked", async () => {
    respond({ status: "CONNECTED", qr: null });
    renderPage();

    expect(
      await screen.findByText(/klaar om PDF.s te versturen/),
    ).toBeInTheDocument();
  });

  /*
   * The connection lives in the WhatsApp service on the server (December
   * 2026). Nothing on this page may suggest it has to stay open.
   */
  it("says the connection stays active on the server when the page or browser is closed", async () => {
    respond({ status: "CONNECTED", qr: null });
    renderPage();

    expect(
      await screen.findByText(/blijft op de server actief, ook als je deze pagina, de browser of Trano sluit/),
    ).toBeInTheDocument();
  });
});

describe("when the QR appears", () => {
  /** The one status that means somebody has to fetch their phone. */
  it("shows the QR while pairing is required", async () => {
    respond({ status: "PAIRING_REQUIRED", qr: "wa-code" });
    renderPage();

    await waitFor(() => expect(qr()).toBeInTheDocument());
  });

  it("shows the scanning instructions with it", async () => {
    respond({ status: "PAIRING_REQUIRED", qr: "wa-code" });
    renderPage();

    expect(
      await screen.findByText("Open WhatsApp op je telefoon"),
    ).toBeInTheDocument();
    expect(screen.getByText("Gekoppelde apparaten")).toBeInTheDocument();
    expect(screen.getByText("Scan deze QR-code")).toBeInTheDocument();
  });

  /**
   * The habit this whole area exists to avoid: telling an operator to scan a
   * code because a websocket blinked. Only PAIRING_REQUIRED means scan.
   */
  it.each(["CONNECTED", "CONNECTING", "DISCONNECTED", "ERROR", "DISABLED"])(
    "shows no QR while %s",
    async (state) => {
      respond({ status: state, qr: null });
      renderPage();

      await status();

      expect(qr()).not.toBeInTheDocument();
    },
  );

  /** Even if a code were somehow returned, the status decides. */
  it("shows no QR for a disconnected service that still carries one", async () => {
    respond({ status: "DISCONNECTED", qr: "stale-code" });
    renderPage();

    expect(await status()).toHaveTextContent("Opnieuw verbinden");
    expect(qr()).not.toBeInTheDocument();
  });
});

describe("polling", () => {
  /** The scan happens on a phone; the page has to notice by itself. */
  it("removes the QR and reports CONNECTED without a refresh", async () => {
    respond(
      { status: "PAIRING_REQUIRED", qr: "wa-code" },
      { status: "CONNECTED", qr: null },
    );
    renderPage();

    await waitFor(() => expect(qr()).toBeInTheDocument());
    await waitFor(
      async () => expect(await status()).toHaveTextContent("Verbonden"),
      { timeout: 6_000 },
    );

    expect(qr()).not.toBeInTheDocument();
  });

  /** A reissued code replaces the previous one rather than accumulating. */
  it("draws the newest QR the service offers", async () => {
    respond(
      { status: "PAIRING_REQUIRED", qr: "first-code" },
      { status: "PAIRING_REQUIRED", qr: "second-code" },
    );
    renderPage();

    await waitFor(() => expect(qr()).toBeInTheDocument());
    await waitFor(() => expect(pairingCalls()).toBeGreaterThan(1), {
      timeout: 6_000,
    });

    expect(screen.getAllByTestId("whatsapp-qr")).toHaveLength(1);
  });

  it("polls the page once, not once per anything", async () => {
    respond({ status: "CONNECTED", qr: null });
    renderPage();

    await status();

    expect(pairingCalls()).toBe(1);
  });

  /**
   * An interval that outlives its page keeps calling a protected endpoint for
   * the rest of the session.
   */
  it("stops polling when the page is unmounted", async () => {
    respond({ status: "PAIRING_REQUIRED", qr: "wa-code" });
    const view = renderPage();

    await waitFor(() => expect(qr()).toBeInTheDocument());
    const afterMount = pairingCalls();

    view.unmount();
    await new Promise((resolve) => setTimeout(resolve, 4_000));

    expect(pairingCalls()).toBe(afterMount);
  }, 10_000);

  /*
   * The page only READS: no call it makes can open, close or reset the
   * connection, so opening or closing it changes nothing on the server.
   */
  it("only ever reads the status — it has no way to touch the connection", async () => {
    respond({ status: "DISCONNECTED", qr: null });
    const view = renderPage();

    await waitFor(() => expect(pairingCalls()).toBeGreaterThanOrEqual(1));
    view.unmount();

    for (const [path, init] of requestMock.mock.calls as [string, RequestInit | undefined][]) {
      expect(path).toBe(PAIRING_PATH);
      expect(init?.method ?? "GET").toBe("GET");
    }
  });
});

describe("when the endpoint fails", () => {
  it("reports the failure rather than an empty page", async () => {
    requestMock.mockRejectedValue(
      new ApiError("UNAUTHORIZED", "Niet aangemeld.", 401),
    );
    renderPage();

    expect(await screen.findByText(/Niet aangemeld/)).toBeInTheDocument();
  });

  it("can be retried from the error state", async () => {
    requestMock.mockRejectedValueOnce(
      new ApiError("SERVICE_UNAVAILABLE", "Even niet bereikbaar.", 503),
    );
    renderPage();

    await screen.findByText(/Even niet bereikbaar/);
    respond({ status: "CONNECTED", qr: null });

    await userEvent.click(screen.getByRole("button", { name: /try again/i }));

    expect(await status()).toHaveTextContent("Verbonden");
  });
});

describe("presentation", () => {
  it("translates the page into Turkish", async () => {
    respond({ status: "PAIRING_REQUIRED", qr: "wa-code" });
    renderPage({ language: "tr" });

    expect(await status()).toHaveTextContent("Eşleştirme gerekli");
    expect(screen.getByText("Bu QR kodu okutun")).toBeInTheDocument();
  });

  /**
   * The QR keeps a white background in BOTH themes. A camera reads dark modules
   * on light ground; inverting it makes the code unscannable on many phones, so
   * this is the one element that deliberately ignores the theme.
   */
  it.each(["light", "dark"] as const)(
    "keeps the QR readable in %s mode",
    async (theme) => {
      respond({ status: "PAIRING_REQUIRED", qr: "wa-code" });
      renderPage({ theme });

      await waitFor(() => expect(qr()).toBeInTheDocument());

      expect(qr()?.className).toContain("bg-white");
    },
  );

  it("renders the rest of the page from theme tokens", async () => {
    respond({ status: "CONNECTED", qr: null });
    renderPage({ theme: "dark" });

    const line = await status();

    expect(line).toHaveTextContent("Verbonden");
    expect(line.className).toContain("text-foreground");
    expect(line.className).not.toMatch(/#[0-9a-f]{3,6}/i);
  });
});

/*
 * ── RE-LINKING WITHOUT A CLICK (December 2026) ──────────────────────────────
 * When the connection drops and WhatsApp turns out to need a new pairing, the
 * QR has to appear by itself; until then the page says what is going on, with
 * the service's own reason, instead of an empty card.
 */
describe("when the connection drops and re-linking may be needed", () => {
  const note = () => screen.queryByTestId("whatsapp-state-note");

  it("3/4/5. a dropped connection that turns out to need pairing: the QR appears by itself, no click", async () => {
    respond(
      { status: "DISCONNECTED", qr: null, detail: "the connection dropped (428); retrying in 1s" },
      { status: "PAIRING_REQUIRED", qr: "fresh-code", detail: "no valid session — a QR code is waiting to be scanned" },
    );
    renderPage();

    expect(await status()).toHaveTextContent("Opnieuw verbinden");
    expect(qr()).not.toBeInTheDocument();

    await waitFor(() => expect(qr()).toBeInTheDocument(), { timeout: 6_000 });
    expect(await status()).toHaveTextContent("Koppeling vereist");
    // Nothing to press: there is no retry or check button on a working page.
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("2. while reconnecting: says it reconnects by itself, shows WHY, and offers no QR", async () => {
    respond({ status: "DISCONNECTED", qr: null, detail: "the connection dropped (440); retrying in 30s" });
    renderPage();

    await waitFor(() => expect(note()).toBeInTheDocument());
    expect(note()).toHaveTextContent("Trano probeert automatisch opnieuw te verbinden");
    expect(note()).toHaveTextContent("QR-code hier vanzelf");
    expect(note()).toHaveTextContent("the connection dropped (440); retrying in 30s");
    expect(qr()).not.toBeInTheDocument();
  });

  it("9. pairing required but no code yet: says one is being made, no empty QR", async () => {
    respond({ status: "PAIRING_REQUIRED", qr: null, detail: null });
    renderPage();

    await waitFor(() => expect(note()).toHaveTextContent("Er wordt een nieuwe QR-code aangemaakt"));
    expect(qr()).not.toBeInTheDocument();
  });

  it("an error the service reports: a clear status and its reason, never 'connected'", async () => {
    respond({ status: "ERROR", qr: null, detail: "clearing the session directory failed (Error: EBUSY); retrying in 5s" });
    renderPage();

    expect(await status()).toHaveTextContent("Storing — WhatsApp is niet bereikbaar");
    expect(note()).toHaveTextContent("niet bereikbaar");
    expect(note()).toHaveTextContent("EBUSY");
    expect(await status()).not.toHaveTextContent("Verbonden");
  });

  it("1. connected: the connected status, no QR and no note", async () => {
    respond({ status: "CONNECTED", qr: null, detail: null });
    renderPage();

    expect(await status()).toHaveTextContent("Verbonden");
    expect(qr()).not.toBeInTheDocument();
    expect(note()).not.toBeInTheDocument();
  });

  it("an older backend without a reason field: no crash, the hint alone", async () => {
    respond({ status: "DISCONNECTED", qr: null });
    renderPage();

    await waitFor(() => expect(note()).toBeInTheDocument());
    expect(note()).not.toHaveTextContent("Laatste melding");
  });

  /*
   * 6. A code kept on screen only because later polls failed can no longer be
   * scanned once WhatsApp's twenty seconds are up: it is taken away and the
   * page says a new one is being fetched.
   */
  it("6. hides a QR that no successful poll has confirmed for longer than a code lives", async () => {
    let call = 0;
    let now = 1_000_000;
    const clock = jest.spyOn(Date, "now").mockImplementation(() => now);

    requestMock.mockImplementation((...args: unknown[]) => {
      if (args[0] !== PAIRING_PATH) {
        return Promise.reject(new Error(`unexpected path ${String(args[0])}`));
      }

      call += 1;

      return call === 1
        ? Promise.resolve({ status: "PAIRING_REQUIRED", qr: "wa-code", detail: null } as never)
        : Promise.reject(new Error("the backend is restarting"));
    });

    try {
      renderPage();
      await waitFor(() => expect(qr()).toBeInTheDocument());

      now += 25_000;

      await waitFor(() => expect(qr()).not.toBeInTheDocument(), { timeout: 6_000 });
      expect(note()).toHaveTextContent("De QR-code is verlopen");
    } finally {
      clock.mockRestore();
    }
  }, 10_000);

  it("keeps a QR on screen through one failed poll while it is still fresh", async () => {
    let call = 0;

    requestMock.mockImplementation((...args: unknown[]) => {
      if (args[0] !== PAIRING_PATH) {
        return Promise.reject(new Error(`unexpected path ${String(args[0])}`));
      }

      call += 1;

      return call === 2
        ? Promise.reject(new Error("one dropped request"))
        : Promise.resolve({ status: "PAIRING_REQUIRED", qr: "wa-code", detail: null } as never);
    });

    renderPage();
    await waitFor(() => expect(qr()).toBeInTheDocument());
    await waitFor(() => expect(call).toBeGreaterThan(1), { timeout: 6_000 });

    expect(qr()).toBeInTheDocument();
    // The failure used to swap the QR for an error with a retry button.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  }, 10_000);
});

/*
 * ── FIVE FAILED RECONNECTS ARE A WARNING, NEVER A NEW QR (December 2026) ────
 * While the service reconnects the attempt is named. Once five failed the page
 * shows a failure ("Storing") and says reconnecting carries on with the
 * pairing kept. A QR appears only when WhatsApp itself ended the pairing.
 */
describe("the automatic reconnects and what follows them", () => {
  const note = () => screen.queryByTestId("whatsapp-state-note");
  const progress = () => screen.queryByTestId("whatsapp-reconnect");

  it.each([1, 2, 3, 4, 5])("names reconnect attempt %i of 5 while reconnecting", async (attempt) => {
    respond({
      status: "DISCONNECTED",
      qr: null,
      detail: `the connection dropped (405); reconnect attempt ${attempt}/5 in 30s`,
      reconnect: { attempt, maxAttempts: 5, exhausted: false },
    } as never);
    renderPage();

    await waitFor(() => expect(progress()).toHaveTextContent(`Opnieuw verbinden — poging ${attempt}/5`));
    expect(qr()).not.toBeInTheDocument();
  });

  it("after five failures: 'Storing', reconnecting carries on, the pairing is kept, and no QR", async () => {
    respond({
      status: "ERROR",
      qr: null,
      detail: "5 reconnect attempts failed (405); the session is kept — attempt 6 in 30s",
      reconnect: { attempt: 5, maxAttempts: 5, exhausted: true },
    } as never);
    renderPage();

    await waitFor(() =>
      expect(progress()).toHaveTextContent(
        "Storing — 5 pogingen om opnieuw te verbinden zijn mislukt. Trano blijft automatisch opnieuw proberen en de koppeling blijft bewaard: er hoeft niets gescand te worden.",
      ),
    );
    expect(await status()).toHaveTextContent("Storing");
    expect(note()).toHaveTextContent("the session is kept");
    expect(note()).not.toHaveTextContent("gestopt");
    expect(qr()).not.toBeInTheDocument();
    expect(screen.queryByText("Scan deze QR-code")).not.toBeInTheDocument();
    // Nothing to press to make it retry. The one button is the deliberate,
    // confirmed way out of a link that keeps failing — never a retry.
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["Opnieuw koppelen"]);
  });

  it("the network returns: 'Storing' gives way to 'Verbonden' by itself", async () => {
    respond(
      {
        status: "ERROR",
        qr: null,
        detail: "12 reconnect attempts failed (network); the session is kept — attempt 13 in 30s",
        reconnect: { attempt: 5, maxAttempts: 5, exhausted: true },
      } as never,
      { status: "CONNECTED", qr: null, detail: null, reconnect: null } as never,
    );
    renderPage();

    await waitFor(() => expect(progress()).toHaveTextContent("Storing"));
    await waitFor(async () => expect(await status()).toHaveTextContent("Verbonden"), { timeout: 6_000 });

    expect(progress()).not.toBeInTheDocument();
    expect(qr()).not.toBeInTheDocument();
  });

  it("WhatsApp ended the pairing: the QR appears by itself, without an attempt line", async () => {
    respond(
      {
        status: "ERROR",
        qr: null,
        detail: "6 reconnect attempts failed (network); the session is kept — attempt 7 in 30s",
        reconnect: { attempt: 5, maxAttempts: 5, exhausted: true },
      } as never,
      {
        status: "PAIRING_REQUIRED",
        qr: "fresh-qr",
        detail: "WhatsApp reported the session invalid (401); a new pairing is needed",
        reconnect: null,
      } as never,
    );
    renderPage();

    await waitFor(() => expect(qr()).toBeInTheDocument(), { timeout: 6_000 });
    expect(await status()).toHaveTextContent("Koppeling vereist");
    expect(progress()).not.toBeInTheDocument();
    expect(screen.getByText("Scan deze QR-code")).toBeInTheDocument();
  });

  it("an older backend without the progress field: no crash, no attempt line", async () => {
    respond({ status: "DISCONNECTED", qr: null, detail: null });
    renderPage();

    await waitFor(() => expect(note()).toBeInTheDocument());
    expect(progress()).not.toBeInTheDocument();
  });
});

/*
 * ── "OPNIEUW KOPPELEN" (December 2026) ──────────────────────────────────────
 * The service keeps its session through every close WhatsApp does not call a
 * logout. This button is the way out of one that is broken anyway — a
 * person's decision, behind a confirmation, because nothing can be sent until
 * somebody scans the new code.
 */
describe("re-linking WhatsApp on request", () => {
  const RESET_PATH = "/api/v1/whatsapp/pairing/reset";

  /** The pairing endpoint answers `before` until the reset, then `after`. */
  function respondAroundReset(
    before: { status: string; qr: string | null },
    after: { status: string; qr: string | null },
    resetOutcome: "accepted" | "refused" = "accepted",
  ): jest.Mock {
    let reset = false;
    const resetCall = jest.fn();

    requestMock.mockImplementation((...args: unknown[]) => {
      const [path, options] = args as [string, { method?: string } | undefined];

      if (path === RESET_PATH) {
        resetCall(options?.method);

        if (resetOutcome === "refused") {
          return Promise.reject(
            new ApiError(
              "SERVICE_UNAVAILABLE",
              "WhatsApp could not start a new pairing. The current link is unchanged; try again shortly.",
              503,
            ),
          );
        }

        reset = true;

        return Promise.resolve({ status: "PAIRING_REQUIRED" } as never);
      }

      return Promise.resolve((reset ? after : before) as never);
    });

    return resetCall;
  }

  it("asks first, and touches nothing when the administrator backs out", async () => {
    const resetCall = respondAroundReset({ status: "ERROR", qr: null }, { status: "PAIRING_REQUIRED", qr: "fresh-qr" });
    renderPage();

    await userEvent.click(await screen.findByRole("button", { name: "Opnieuw koppelen" }));
    expect(screen.getByText("WhatsApp opnieuw koppelen?")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Annuleren" }));

    expect(resetCall).not.toHaveBeenCalled();
    expect(screen.queryByText("WhatsApp opnieuw koppelen?")).not.toBeInTheDocument();
  });

  it("once confirmed: POSTs the reset once and shows the new QR without a refresh", async () => {
    const resetCall = respondAroundReset({ status: "CONNECTED", qr: null }, { status: "PAIRING_REQUIRED", qr: "fresh-qr" });
    renderPage();

    await userEvent.click(await screen.findByRole("button", { name: "Opnieuw koppelen" }));
    await userEvent.click(screen.getByRole("button", { name: "Koppeling verwijderen" }));

    expect(resetCall).toHaveBeenCalledTimes(1);
    expect(resetCall).toHaveBeenCalledWith("POST");
    await waitFor(() => expect(qr()).toBeInTheDocument());
    expect(screen.queryByText("WhatsApp opnieuw koppelen?")).not.toBeInTheDocument();
  });

  it("a refusal stays on screen with the backend's reason, and the dialog stays open", async () => {
    respondAroundReset({ status: "ERROR", qr: null }, { status: "PAIRING_REQUIRED", qr: "fresh-qr" }, "refused");
    renderPage();

    await userEvent.click(await screen.findByRole("button", { name: "Opnieuw koppelen" }));
    await userEvent.click(screen.getByRole("button", { name: "Koppeling verwijderen" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("The current link is unchanged");
    expect(screen.getByText("WhatsApp opnieuw koppelen?")).toBeInTheDocument();
    expect(qr()).not.toBeInTheDocument();
  });

  /** A QR is already waiting: there is no session left to discard. */
  it("is not offered while pairing is already required", async () => {
    respond({ status: "PAIRING_REQUIRED", qr: "waiting-qr" });
    renderPage();

    await waitFor(() => expect(qr()).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Opnieuw koppelen" })).not.toBeInTheDocument();
  });

  /** Switched off means no service, and so no session to discard. */
  it("is not offered while WhatsApp is switched off", async () => {
    respond({ status: "DISABLED", qr: null });
    renderPage();

    expect(await status()).toHaveTextContent("WhatsApp staat uit");
    expect(screen.queryByRole("button", { name: "Opnieuw koppelen" })).not.toBeInTheDocument();
  });
});
