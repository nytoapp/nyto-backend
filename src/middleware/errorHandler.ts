import type { NextFunction, Request, Response } from "express";

export class AppError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
) {
  if (err instanceof AppError) {
    return res.status(err.statusCode).json({ error: err.message });
  }

  // A unique constraint lost to a concurrent request: the client should
  // refresh and retry, not see a server fault.
  if (isPrismaCode(err, "P2002")) {
    return res.status(409).json({ error: "That changed just now. Please refresh and try again." });
  }
  // Body-parser and similar middleware attach a 4xx status (malformed JSON,
  // payload too large). Pass it on without leaking internals.
  const status = httpStatusOf(err);
  if (status !== null && status >= 400 && status < 500) {
    return res.status(status).json({ error: status === 413 ? "Request too large" : "Invalid request" });
  }

  console.error(err);
  return res.status(500).json({ error: "Internal server error" });
}

function isPrismaCode(err: unknown, code: string): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === code;
}

function httpStatusOf(err: unknown): number | null {
  if (typeof err !== "object" || err === null) return null;
  const e = err as { status?: unknown; statusCode?: unknown };
  const status = typeof e.status === "number" ? e.status : e.statusCode;
  return typeof status === "number" ? status : null;
}
