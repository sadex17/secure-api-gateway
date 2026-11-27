import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

// Attach a typed correlation id to every request. Must be registered before
// any logging or proxying middleware.
declare module 'express-serve-static-core' {
  interface Request {
    /** Correlation id: echoed from the client or generated. */
    id: string;
  }
}

const INCOMING_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Clients may send their own `X-Request-Id` for end-to-end tracing; anything
 * else (missing, overlong, exotic characters) is replaced with a UUID so
 * log injection via crafted ids is impossible. The final id is always echoed
 * back — the proxy forwards it upstream as well.
 */
export function requestId() {
  return (req: Request, res: Response, next: NextFunction): void => {
    const incoming = req.get('X-Request-Id');
    req.id = incoming !== undefined && INCOMING_ID_PATTERN.test(incoming) ? incoming : randomUUID();
    res.setHeader('X-Request-Id', req.id);
    next();
  };
}
