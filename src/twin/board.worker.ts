/**
 * The board's worker. Before any firmware runs, everything that could reach
 * the network or storage is removed from this realm, so a sketch can only
 * talk to the simulated pins and serial port.
 */
import { createRuntime } from './runtime';
import { installStringMethods } from './sketch-runtime';
import type { BoardRuntime, Firmware, SliceInput } from './protocol';

const scope = self as unknown as Record<string, unknown> & { postMessage(m: unknown): void };
// keep what the worker itself needs before taking the rest away
const post = scope.postMessage.bind(scope);

const BLOCKED = [
  'fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'EventSource', 'WebTransport', 'importScripts',
  'indexedDB', 'caches', 'BroadcastChannel', 'Worker', 'SharedWorker', 'navigator', 'Request', 'Response',
  'FileReaderSync', 'RTCPeerConnection', 'RTCDataChannel', 'CookieStore', 'cookieStore', 'storage', 'postMessage',
];
for (const name of BLOCKED) {
  for (let o: object | null = scope; o; o = Object.getPrototypeOf(o)) {
    const d = Object.getOwnPropertyDescriptor(o, name);
    if (!d) continue;
    try {
      Object.defineProperty(o, name, { value: undefined, configurable: false, writable: false });
    } catch {
      // a property that cannot be redefined cannot reach anything once shadowed below
    }
  }
  try { Object.defineProperty(scope, name, { value: undefined, configurable: false, writable: false }); } catch { /* already locked */ }
}
installStringMethods();

let runtime: BoardRuntime | null = null;

const onMessage = async (e: MessageEvent<{ type: 'load'; firmware: Firmware } | { type: 'slice'; input: SliceInput }>) => {
  const msg = e.data;
  try {
    if (msg.type === 'load') {
      runtime = createRuntime(msg.firmware);
      post({ type: 'loaded', result: runtime.load() });
    } else if (msg.type === 'slice') {
      if (!runtime) throw new Error('No firmware is loaded.');
      post({ type: 'slice', output: await runtime.slice(msg.input) });
    }
  } catch (err) {
    post({ type: 'fault', message: err instanceof Error ? err.message : String(err) });
  }
};
scope.onmessage = onMessage;
// then fixed, so firmware cannot take over the messages
Object.defineProperty(scope, 'onmessage', { value: onMessage, writable: false, configurable: false });
