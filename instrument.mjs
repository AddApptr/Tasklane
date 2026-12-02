// Sentry bootstrap (loaded before the app via NODE_OPTIONS=--import=/app/instrument.mjs; see docker-compose). 2026-11-10.
// Active only when SENTRY_DSN is set in the environment; no tracing, no PII, errors + unhandled rejections only.
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import * as Sentry from "@sentry/node";
// NODE_OPTIONS also applies to one-off commands run in the container: `docker exec <c> node -e '…'`
// and the REPL (no script path), or a throwaway script copied in (`node /tmp/check.mjs`). Only a
// script that lives in the app directory, next to this file, is the application; a typo in a debug
// one-liner or a scratch script that cannot resolve its imports is not an application error.
const appDir = dirname(fileURLToPath(import.meta.url));
const script = process.argv[1] ? resolve(process.argv[1]) : "";
const adHoc = !script.startsWith(appDir + sep);
if (process.env.SENTRY_DSN && !adHoc) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT || "production",
    release: process.env.SENTRY_RELEASE || (process.env.PIPER_TAG ? `${process.env.SENTRY_SERVICE || "app"}@${process.env.PIPER_TAG}` : undefined),
    tracesSampleRate: 0,
    sendDefaultPii: false,
  });
}
