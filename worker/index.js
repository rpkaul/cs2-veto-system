// Cloudflare Worker entry point.
// - /api/* and /ws go to the VetoHub Durable Object (REST API and realtime rooms)
// - /manifest.json is generated from the branding settings
// - HTML pages get the branding injected; other static files are served directly

import { getBrand, brandHtml, manifest } from './brand.js';

export { VetoHub } from './hub.js';

export default {
    async fetch(request, env) {
        const url = new URL(request.url);

        if (url.pathname.startsWith('/api/') || url.pathname === '/ws') {
            const hub = env.VETO_HUB.get(env.VETO_HUB.idFromName('global'));
            return hub.fetch(request);
        }

        const brand = getBrand(env);

        if (url.pathname === '/manifest.json') {
            return Response.json(manifest(brand), { headers: { 'Cache-Control': 'public, max-age=300' } });
        }

        const response = await env.ASSETS.fetch(request);
        const type = response.headers.get('Content-Type') || '';
        if (!type.includes('text/html')) return response;

        const branded = brandHtml(response, brand, request.url);
        const headers = new Headers(branded.headers);
        headers.set('Cache-Control', 'no-cache'); // branding can change without a new build
        headers.delete('ETag');
        return new Response(branded.body, { status: branded.status, headers });
    }
};
