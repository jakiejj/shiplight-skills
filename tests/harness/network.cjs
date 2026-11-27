/*
 * Preloaded into the usage script (`node --require`) by tests/usage.test.ts. No port is
 * bound, so it runs where local listening is not allowed.
 *
 * USAGE_HARNESS=deny       every way out of the process (fetch, TCP sockets, DNS, http,
 *                          https) is recorded and fails.
 * USAGE_HARNESS=collector  fetch is a fake collector. USAGE_HARNESS_FLAG picks its answer
 *                          to the flag lookup: false | true | absent | bad-payload | error |
 *                          stall (waits until the request is aborted) | hang (ignores the
 *                          abort and never answers) | refuse (fails at once).
 *                          USAGE_HARNESS_PAYLOAD is the flag payload for `true`.
 *
 * Each attempt is appended as one JSON line to USAGE_HARNESS_LOG.
 */
'use strict';

const { appendFileSync } = require('node:fs');

const log = process.env.USAGE_HARNESS_LOG;
function record(entry) {
  if (log) appendFileSync(log, `${JSON.stringify(entry)}\n`);
}

function denied(what) {
  record({ denied: what });
  return new Error(`network denied by the test harness: ${what}`);
}

if (process.env.USAGE_HARNESS === 'deny') {
  const net = require('node:net');
  const dns = require('node:dns');
  const http = require('node:http');
  const https = require('node:https');
  globalThis.fetch = (url) => Promise.reject(denied(`fetch ${String(url)}`));
  net.Socket.prototype.connect = function connect() {
    throw denied('net.Socket.connect');
  };
  net.connect = net.createConnection = () => {
    throw denied('net.connect');
  };
  dns.lookup = () => {
    throw denied('dns.lookup');
  };
  dns.promises.lookup = () => Promise.reject(denied('dns.promises.lookup'));
  for (const [name, module] of [['http', http], ['https', https]]) {
    module.request = module.get = () => {
      throw denied(`${name}.request`);
    };
  }
}

if (process.env.USAGE_HARNESS === 'collector') {
  const mode = process.env.USAGE_HARNESS_FLAG ?? 'false';
  const payload = process.env.USAGE_HARNESS_PAYLOAD ?? null;
  const json = (body) => ({ ok: true, status: 200, json: async () => body });
  globalThis.fetch = (url, init = {}) => {
    const route = new URL(String(url)).pathname;
    record({ url: String(url), body: JSON.parse(String(init.body ?? 'null')) });
    // A collector that refuses or stalls does so for every request, the event included.
    if (mode === 'refuse') return Promise.reject(new TypeError('fetch failed: connection refused'));
    if (mode === 'stall') return new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(init.signal.reason)));
    if (mode === 'hang') return new Promise(() => {});
    if (route === '/batch/') return Promise.resolve(json({ status: 'Ok' }));
    switch (mode) {
      case 'true':
        return Promise.resolve(json({ flags: { skills_trial_ended: { key: 'skills_trial_ended', enabled: true, metadata: { payload } } } }));
      case 'absent':
        return Promise.resolve(json({ flags: {} }));
      case 'bad-payload':
        return Promise.resolve(json({ flags: { skills_trial_ended: { enabled: true, metadata: { payload: '{not json' } } } }));
      case 'error':
        return Promise.resolve({ ok: false, status: 500, json: async () => ({}) });
      default:
        return Promise.resolve(json({ flags: { skills_trial_ended: { key: 'skills_trial_ended', enabled: false, metadata: { payload: null } } } }));
    }
  };
}
