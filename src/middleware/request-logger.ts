import type { NextFunction, Request, Response } from 'express';

interface AccessLogger {
  info: (obj: Record<string, unknown>, msg: string) => void;
}

/**
 * Minimal structured access log: one line per completed request with method,
 * path, status, and latency. Deliberately excludes headers, query strings,
 * and bodies — those routinely carry credentials and PII.
 */
export function requestLogger(logger: AccessLogger) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const startedAt = Date.now();
    res.on('finish', () => {
      logger.info(
        {
          method: req.method,
          path: req.path,
          status: res.statusCode,
          durationMs: Date.now() - startedAt,
          requestId: req.id,
        },
        'request completed',
      );
    });
    next();
  };
}
