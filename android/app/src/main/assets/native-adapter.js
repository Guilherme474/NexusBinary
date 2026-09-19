// Android-only transport adapter. No radar, history, login or signal engine.
(() => {
  'use strict';
  if (window !== window.top || location.origin !== 'https://nexusbinary.up.railway.app' || !window.NexusNativeTransport) return;
  const transport = window.NexusNativeTransport;
  const pending = new Map();
  let nextId = 0;
  transport.onmessage = event => {
    let reply;
    try { reply = JSON.parse(event.data); } catch (_) { return; }
    const task = pending.get(reply.id);
    if (!task) return;
    pending.delete(reply.id);
    clearTimeout(task.timer);
    reply.ok ? task.resolve(reply.value) : task.reject(new Error(reply.error || 'native_unavailable'));
  };
  const call = (method, args = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('native_timeout')); }, 15000);
    pending.set(id, {resolve, reject, timer});
    try { transport.postMessage(JSON.stringify({id, method, args})); }
    catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
  });
  const send = (method, args) => { void call(method, args).catch(() => {}); };
  let identity;
  const device = () => identity || (identity = call('identity').catch(error => { identity = null; throw error; }));

  // Preserve the installed Android Keystore key/ANDROID_ID while keeping the
  // site's Firebase auth, access checks, endpoints and response handling intact.
  const originalFetch = window.fetch.bind(window);
  const devicePaths = new Set(['/web-api/account/device/bind', '/web-api/device/challenge', '/web-api/access/trial/activate', '/web-api/access/status']);
  window.fetch = async function(input, init) {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.origin !== location.origin || !devicePaths.has(url.pathname)) return originalFetch(input, init);
    const request = new Request(input, init);
    const id = await device();
    if (url.pathname === '/web-api/access/status' && request.method === 'GET') {
      url.searchParams.set('deviceId', id.deviceId);
      return originalFetch(new Request(url.href, request));
    }
    if (request.method !== 'POST') return originalFetch(input, init);
    const body = JSON.parse(await request.clone().text());
    body.deviceId = id.deviceId;
    body.publicKey = id.publicKey;
    if (url.pathname === '/web-api/access/trial/activate') body.signature = await call('sign', {challenge: body.challenge});
    return originalFetch(new Request(request, {body: JSON.stringify(body)}));
  };

  const prefs = () => ({
    enabled: localStorage.getItem('nexusNotif') !== '0',
    timeframe: localStorage.getItem('nexusStrategyTf') || 'M1',
    recovery: localStorage.getItem('nexusRecoveryMode') || 'NONE',
    marketMode: localStorage.getItem('nexusMarketMode') || 'REGULAR'
  });
  function attach(bridge) {
    if (!bridge) return bridge;
    const wrap = (name, after) => {
      const original = bridge[name];
      if (typeof original !== 'function') return;
      bridge[name] = function(...args) {
        const result = original.apply(this, args);
        after(args);
        return result;
      };
    };
    wrap('setCloudAuthToken', args => send('auth', {authenticated: Boolean(String(args[0] || '').trim())}));
    for (const name of ['setCloudConfig', 'setCloudStrategy', 'setCloudStrategyMode']) wrap(name, () => send('preferences', prefs()));
    wrap('setPushEnabled', args => send('preferences', {...prefs(), enabled: Boolean(args[0]), requestPermission: Boolean(args[1])}));
    bridge.setAccessAuthorized = authorized => send('authorized', {authorized: Boolean(authorized)});
    bridge.notifySignal = (title, body) => send('notify', {title: String(title || ''), body: String(body || '')});
    send('preferences', prefs());
    return bridge;
  }
  // The getter remains undefined until the official web-shim assigns its bridge.
  // Thus its early-return guard never selects a legacy native CloudClient.
  let webBridge;
  Object.defineProperty(window, 'NexusAndroid', {
    configurable: true, enumerable: true,
    get() { return webBridge; },
    set(value) { webBridge = attach(value); }
  });
})();
