// Minimal Socket.IO-style client over a plain WebSocket (Cloudflare Durable Object backend).
// Messages are JSON: { e: eventName, d: data }.
// Supports on/off/emit, a 'connect' event on every (re)connect, auto-reconnect with backoff,
// a small send queue while disconnected, and keep-alive pings.

export function createSocket(baseUrl) {
    const wsUrl = baseUrl.replace(/^http/, 'ws').replace(/\/$/, '') + '/ws';
    const listeners = new Map();
    let ws = null;
    let queue = [];
    let retry = 0;
    let pingTimer = null;

    const fire = (event, data) => {
        const set = listeners.get(event);
        if (!set) return;
        [...set].forEach(fn => { try { fn(data); } catch (err) { console.error(err); } });
    };

    const api = {
        connected: false,
        on(event, fn) {
            if (!listeners.has(event)) listeners.set(event, new Set());
            listeners.get(event).add(fn);
            return api;
        },
        off(event, fn) {
            if (!fn) listeners.delete(event);
            else if (listeners.has(event)) listeners.get(event).delete(fn);
            return api;
        },
        emit(event, data) {
            const msg = JSON.stringify({ e: event, d: data });
            if (ws && ws.readyState === WebSocket.OPEN) ws.send(msg);
            else if (queue.length < 20) queue.push(msg);
            return api;
        }
    };

    function connect() {
        ws = new WebSocket(wsUrl);
        ws.onopen = () => {
            retry = 0;
            api.connected = true;
            const pending = queue;
            queue = [];
            pending.forEach(m => ws.send(m));
            fire('connect');
            clearInterval(pingTimer);
            pingTimer = setInterval(() => {
                if (ws.readyState === WebSocket.OPEN) ws.send('{"e":"ping"}');
            }, 30000);
        };
        ws.onmessage = (ev) => {
            let msg;
            try { msg = JSON.parse(ev.data); } catch { return; }
            if (msg && typeof msg.e === 'string' && msg.e !== 'pong') fire(msg.e, msg.d);
        };
        ws.onclose = () => {
            const wasConnected = api.connected;
            api.connected = false;
            clearInterval(pingTimer);
            if (wasConnected) fire('disconnect');
            setTimeout(connect, Math.min(10000, 500 * 2 ** retry++));
        };
        ws.onerror = () => { /* onclose handles reconnect */ };
    }

    connect();
    return api;
}
