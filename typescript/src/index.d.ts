import type { RequestHandler } from "express";
export interface BugleOptions {
  /** Bugle server base URL, for example https://bugle.example.com. */
  url?: string;
  /** Fly app name. Defaults to BUGLE_APP. */
  app?: string;
  /** Machine id. Defaults to FLY_MACHINE_ID. */
  machine?: string;
  /** Shared Bugle ingestion secret. Defaults to BUGLE_INGESTION_KEY. */
  ingestionKey?: string;
  /** Beacon request timeout in milliseconds. Defaults to 2000. */
  timeoutMs?: number;
}

/** Express middleware that reports every completed response. */
export function bugle(options?: BugleOptions): RequestHandler;
