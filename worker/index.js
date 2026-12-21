// Cloudflare Worker entry point.
// - /api/* and /ws go to the VetoHub Durable Object (REST API + realtime rooms)
// - everything else is served from the React build (static assets, SPA fallback)

export { VetoHub } from './hub.js';

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        if (url.pathname.startsWith('/api/') || url.pathname === '/ws') {
            const hub = env.VETO_HUB.get(env.VETO_HUB.idFromName('global'));
            return hub.fetch(request);
        }
        return env.ASSETS.fetch(request);
    }
};
