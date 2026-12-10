"use client";

import { useEffect, useRef, useState } from "react";

import { fetchWhatsAppPairing, type WhatsAppPairing } from "@/lib/api/whatsapp";

/**
 * How often the status is re-read while the page is open.
 *
 * Three seconds: fast enough that scanning a code feels immediate, slow enough
 * that an admin screen left open all afternoon is not a load. ONE request for
 * the page — never one per row of anything.
 */
const POLL_INTERVAL_MS = 3_000;

/**
 * How long a QR may stay on screen without a successful poll confirming it.
 *
 * WhatsApp's later pairing codes live twenty seconds. A code older than that,
 * kept only because the last polls failed, can no longer be scanned and is
 * not drawn as if it could; the page says a new one is being fetched.
 */
const QR_MAX_AGE_MS = 20_000;

/**
 * The pairing state, re-read while the page is open.
 *
 * ── WHY NOT `useAsync` ──────────────────────────────────────────────────────
 * That hook fetches once per dependency change, which is right for a list and
 * wrong for a screen whose whole purpose is to notice a change made on somebody
 * else's phone. This polls, and it stops the moment the page is unmounted — the
 * interval is cleared AND the in-flight request is aborted, so a slow response
 * cannot call `setState` on a component that is gone.
 *
 * A failed poll does NOT clear what is on screen: a single dropped request
 * should not blank the QR an operator is in the middle of scanning. Only the
 * first failure, when there is nothing to show yet, becomes an error state.
 */
export function usePairingPoll() {
  const [data, setData] = useState<WhatsAppPairing | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [qrExpired, setQrExpired] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const lastSuccessAt = useRef<number | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let stopped = false;

    async function poll(): Promise<void> {
      try {
        const next = await fetchWhatsAppPairing(controller.signal);

        if (!stopped) {
          lastSuccessAt.current = Date.now();
          setData(next);
          setError(null);
          setQrExpired(false);
        }
      } catch (failure: unknown) {
        // An abort is this component going away, not a problem to report.
        if (!stopped && !controller.signal.aborted) {
          /*
           * Only a failure BEFORE anything was shown becomes the error state.
           * Read from the ref, not from `data`: the closure holds the `data`
           * of the first render — always null — so every failed poll used to
           * replace a QR being scanned with an error and a retry button.
           */
          const hasShownSomething = lastSuccessAt.current !== null;

          setError((previous: unknown) => (hasShownSomething ? previous : failure));
          // The code on screen is only as fresh as the last answer.
          setQrExpired(lastSuccessAt.current !== null && Date.now() - lastSuccessAt.current > QR_MAX_AGE_MS);
        }
      }
    }

    void poll();
    const timer = setInterval(() => void poll(), POLL_INTERVAL_MS);

    return () => {
      stopped = true;
      clearInterval(timer);
      controller.abort();
    };
  }, [reloadToken]);

  return {
    data,
    error,
    qrExpired,
    reload: () => {
      setError(null);
      setReloadToken((token) => token + 1);
    },
  };
}
