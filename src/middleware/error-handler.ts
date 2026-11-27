import type { NextFunction, Request, Response } from 'express';

/**
 * Discriminated application error. Throw (or forward) this from any handler
 * or middleware for *expected* failures (bad input, missing resource, auth
 * problems in later phases). The central error middleware maps it to a safe
 * JSON response. Anything else becomes a generic 500 — internals never leak.
 */
export class GatewayError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'GatewayError';
    this.status = status;
    this.code = code;
  }
}

/** Consistent 404 for every unknown route. Registered after all routes. */
export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: `Route ${req.method} ${req.path} not found`,
    },
  });
}

interface ErrorWithStatus {
  status?: unknown;
  statusCode?: unknown;
  type?: unknown;
}

/**
 * Central error-handling middleware — the ONLY place error responses are
 * shaped. Must be registered last, with the 4-arg signature, or Express
 * will not call it. Rules:
 * - GatewayError → its own status/code/message (safe by construction).
 * - express.json() SyntaxError ("entity.parse.failed") → 400 INVALID_JSON.
 * - Numeric err.status/statusCode in 400-599 → that status, generic message.
 * - Everything else → 500 with a fully generic message; details stay in logs.
 */
export function errorHandler(
  logger: { error: (obj: unknown, msg: string) => void; warn: (obj: unknown, msg: string) => void },
) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    if (err instanceof GatewayError) {
      if (err.status >= 500) {
        logger.error({ err, method: req.method, path: req.path }, 'Request failed');
      } else {
        logger.warn({ status: err.status, code: err.code, path: req.path }, 'Request rejected');
      }
      res.status(err.status).json({ error: { code: err.code, message: err.message } });
      return;
    }

    const candidate = err as ErrorWithStatus | null;
    const type = typeof candidate?.type === 'string' ? candidate.type : undefined;
    if (err instanceof SyntaxError && type === 'entity.parse.failed') {
      logger.warn({ path: req.path }, 'Invalid JSON body rejected');
      res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Request body is not valid JSON' } });
      return;
    }

    const rawStatus = candidate?.status ?? candidate?.statusCode;
    const status =
      typeof rawStatus === 'number' && Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus < 600
        ? rawStatus
        : 500;

    if (status >= 500) {
      // Full error (incl. stack) goes to server logs only — never to clients.
      logger.error({ err, method: req.method, path: req.path }, 'Unhandled request error');
      res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' } });
      return;
    }
    logger.warn({ status, path: req.path }, 'Request rejected');
    res.status(status).json({ error: { code: 'REQUEST_ERROR', message: 'Bad Request' } });
  };
}
