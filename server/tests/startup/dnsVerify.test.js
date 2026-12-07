import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  checkChallenge,
  checkChallengeWithTimeout,
  normalizeHost,
  startChallenge,
} from '../../src/services/dnsVerify.js';

const REAL = 'real';
const MOCK = 'mock';

describe('dnsVerify', () => {
  beforeEach(() => {
    process.env.DNS_VERIFY_MODE = REAL;
  });

  afterEach(() => {
    process.env.DNS_VERIFY_MODE = MOCK;
  });

  it('normalizes the host and builds the expected TXT challenge', () => {
    const challenge = startChallenge('HTTPS://WWW.Example.COM/path?q=1');

    expect(challenge.host).toBe('www.example.com');
    expect(challenge.recordHost).toBe('_sparkup-verify.www.example.com');
    expect(challenge.recordValue).toMatch(
      /^sparkup-site-verification=[a-f0-9]{32}$/
    );
  });

  it('generates a fresh random token each time', () => {
    const first = startChallenge('https://example.com');
    const second = startChallenge('https://example.com');

    expect(first.recordValue).not.toBe(second.recordValue);
  });

  it('joins chunked TXT records before an exact comparison', async () => {
    let seenHost = null;
    const resolver = async (host) => {
      seenHost = host;
      return [['sparkup-site-verification=', 'abc', '123']];
    };

    const result = await checkChallenge(
      {
        recordHost: '_sparkup-verify.example.com',
        recordValue: 'sparkup-site-verification=abc123',
      },
      resolver
    );

    expect(seenHost).toBe('_sparkup-verify.example.com');
    expect(result).toEqual({ verified: true });
  });

  it('accepts an exact match among several records', async () => {
    const resolver = async () => [
      ['unrelated=1'],
      ['sparkup-site-verification=', 'deadbeef'],
      ['sparkup-site-verification=deadbeef-extra'],
    ];

    await expect(
      checkChallenge(
        {
          recordHost: '_sparkup-verify.example.com',
          recordValue: 'sparkup-site-verification=deadbeef',
        },
        resolver
      )
    ).resolves.toEqual({ verified: true });
  });

  it('does not verify a partial or different record', async () => {
    const resolver = async () => [
      ['sparkup-site-verification=dead'],
      ['sparkup-site-verification=deadbeef '],
    ];

    await expect(
      checkChallenge(
        {
          recordHost: '_sparkup-verify.example.com',
          recordValue: 'sparkup-site-verification=deadbeef',
        },
        resolver
      )
    ).resolves.toEqual({ verified: false });
  });

  it.each(['ENOTFOUND', 'ENODATA'])(
    'returns false when DNS reports %s',
    async (code) => {
      const resolver = async () => {
        const error = new Error(code);
        error.code = code;
        throw error;
      };

      await expect(
        checkChallenge(
          {
            recordHost: '_sparkup-verify.example.com',
            recordValue: 'sparkup-site-verification=abc',
          },
          resolver
        )
      ).resolves.toEqual({ verified: false });
    }
  );

  it.each(['ETIMEOUT', 'ESERVFAIL', 'ECONNREFUSED'])(
    'maps %s to DNS_LOOKUP_FAILED',
    async (code) => {
      const resolver = async () => {
        const error = new Error(code);
        error.code = code;
        throw error;
      };

      await expect(
        checkChallenge(
          {
            recordHost: '_sparkup-verify.example.com',
            recordValue: 'sparkup-site-verification=abc',
          },
          resolver
        )
      ).rejects.toMatchObject({
        status: 502,
        code: 'DNS_LOOKUP_FAILED',
      });
    }
  );

  it('returns verified in mock mode without calling the resolver', async () => {
    process.env.DNS_VERIFY_MODE = MOCK;
    let called = false;
    const resolver = async () => {
      called = true;
      throw new Error('should not be called');
    };

    await expect(
      checkChallenge(
        {
          recordHost: '_sparkup-verify.example.com',
          recordValue: 'sparkup-site-verification=abc',
        },
        resolver
      )
    ).resolves.toEqual({ verified: true });
    expect(called).toBe(false);
  });

  it('times out a hanging resolver with DNS_LOOKUP_FAILED', async () => {
    const resolver = () => new Promise(() => {});

    await expect(
      checkChallengeWithTimeout(
        {
          recordHost: '_sparkup-verify.example.com',
          recordValue: 'sparkup-site-verification=abc',
        },
        resolver,
        10
      )
    ).rejects.toMatchObject({
      status: 502,
      code: 'DNS_LOOKUP_FAILED',
    });
  });

  it('normalizes hosts and rejects invalid URLs', () => {
    expect(normalizeHost('https://Example.COM/a')).toBe('example.com');
    expect(normalizeHost('not a url')).toBeNull();
  });
});
