import type { Request, RequestHandler } from "express";
export interface BugleOptions {
  /** Bugle server base URL, for example https://bugle.example.com. */
  url?: string;
  /** Fly app name. Defaults to BUGLE_APP. */
  app?: string;
  /** Machine id. Defaults to FLY_MACHINE_ID. */
  machine?: string;
  /** Shared Bugle ingestion secret. Defaults to BUGLE_INGESTION_KEY. */
  ingestionKey?: string;
  /** HMAC secret used to pseudonymize an app-supplied stable identity. Defaults to BUGLE_FINGERPRINT_SECRET. */
  fingerprintSecret?: string;
  /** Resolve the authenticated user or first-party device identifier; the raw value is never sent. */
  identity?: (request: Request) => string | number | null | undefined;
  /** Override the route label. Defaults to the Express route template, then the request path. */
  endpoint?: (request: Request) => string | undefined;
  /** Label known background/polling calls as browser or user-triggered calls as user. */
  trafficType?: (request: Request) => "browser" | "user" | undefined;
  /** Beacon request timeout in milliseconds. Defaults to 2000. */
  timeoutMs?: number;
}

/** Express middleware that reports every completed response. */
export function bugle(options?: BugleOptions): RequestHandler;
