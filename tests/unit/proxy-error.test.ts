import { describe, expect, it } from 'vitest';
import { mapProxyError } from '../../src/proxy/proxy.middleware.js';

describe('mapProxyError', () => {
  it.each([['ETIMEDOUT'], ['ESOCKETTIMEDOUT']])('maps %s to 504 Gateway Timeout', (code) => {
    expect(mapProxyError({ code, message: 'connect timed out' })).toEqual({
      status: 504,
      code: 'GATEWAY_TIMEOUT',
    });
  });

  it('maps timeout wording without a code to 504', () => {
    expect(mapProxyError({ message: 'proxy timeout exceeded' })).toEqual({
      status: 504,
      code: 'GATEWAY_TIMEOUT',
    });
  });

  it.each([['ECONNREFUSED'], ['ENOTFOUND'], ['ECONNRESET'], ['EHOSTUNREACH'], ['EPROTO']])(
    'maps %s to 502 Bad Gateway',
    (code) => {
      expect(mapProxyError({ code, message: 'connection refused' })).toEqual({
        status: 502,
        code: 'BAD_GATEWAY',
      });
    },
  );

  it('maps unknown failures to 502, never 500 (the gateway itself is fine)', () => {
    expect(mapProxyError({})).toEqual({ status: 502, code: 'BAD_GATEWAY' });
    expect(mapProxyError({ message: 'socket hang up' })).toEqual({
      status: 502,
      code: 'BAD_GATEWAY',
    });
  });
});
