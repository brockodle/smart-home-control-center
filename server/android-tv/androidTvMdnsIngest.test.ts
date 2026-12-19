import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ingestWifiDebugMdns, WifiDebugMdnsIngestError } from './androidTvMdnsIngest.js';

describe('androidTvMdnsIngest', () => {
  it('rejects empty body', () => {
    assert.throws(
      () => ingestWifiDebugMdns({}),
      (err: unknown) =>
        err instanceof WifiDebugMdnsIngestError &&
        err.status === 400 &&
        err.code === 'invalid_request'
    );
  });

  it('rejects public connect hosts before device resolve', () => {
    assert.throws(
      () =>
        ingestWifiDebugMdns({
          connect: { host: '8.8.8.8', port: 5555, mdnsName: 'adb-x-conn' },
        }),
      (err: unknown) =>
        err instanceof WifiDebugMdnsIngestError &&
        err.status === 400 &&
        /connect host/i.test(err.message)
    );
  });

  it('rejects invalid pairing ports', () => {
    assert.throws(
      () =>
        ingestWifiDebugMdns({
          pairing: { host: 'device.example', port: 0 },
        }),
      (err: unknown) =>
        err instanceof WifiDebugMdnsIngestError &&
        err.status === 400 &&
        /pairing port/i.test(err.message)
    );
  });
});
