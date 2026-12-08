'use strict';

// NEXUS Cloud watchdog: an IQ websocket can emit "error" without reaching
// "close" immediately. server.js marks the feed disconnected on "error", and
// its scan watchdog then stops. Force the failed socket through the normal
// close path so server.js schedules a fresh login/reconnect instead of leaving
// the last operation stuck forever.
const WebSocket = require('ws');
const originalEmit = WebSocket.prototype.emit;

if (!WebSocket.prototype.__nexusErrorGuardInstalled) {
  Object.defineProperty(WebSocket.prototype, '__nexusErrorGuardInstalled', {
    value: true,
    configurable: false,
    enumerable: false,
    writable: false
  });

  WebSocket.prototype.emit = function nexusGuardedEmit(event, ...args) {
    const result = originalEmit.call(this, event, ...args);
    if (event === 'error') {
      const socket = this;
      setImmediate(() => {
        try {
          if (socket.readyState !== WebSocket.CLOSED && socket.readyState !== WebSocket.CLOSING) {
            if (typeof socket.terminate === 'function') socket.terminate();
            else socket.close();
          }
        } catch (_) {}
      });
    }
    return result;
  };
}

