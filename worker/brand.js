// Branding, read from Worker variables so each deployment can set its own
// name, logo and footer without editing code. Every value is optional.
//
//   BRAND_NAME             Organisation name, used in the page title and Discord messages
//   BRAND_LOGO_URL         Logo shown in the app and used as the favicon (path or https URL)
//   BRAND_FOOTER           Footer text, for example "Acme Esports | contact@acme.gg"
//   BRAND_DESCRIPTION      Description for search engines and link previews
//   BRAND_FINISHED_MESSAGE Shown to everyone when a veto is complete
//   BRAND_GITHUB_URL       GitHub link in the footer; set to "none" to hide it
//   BRAND_WEBSITE_URL      Link to the organisation's website in the footer (off by default)

const DEFAULTS = {
    name: '',
    logoUrl: '/brand/logo.svg',
    footer: 'CS2 Map Veto',
    description: 'Real-time map veto for Counter-Strike 2 matches.',
    finishedMessage: 'VETO COMPLETED',
    githubUrl: 'https://github.com/rpkaul/cs2-veto-system',
    websiteUrl: ''
};

const MAX_LENGTH = 300;

const text = (value, fallback) =>
    (typeof value === 'string' && value.trim()) ? value.trim().slice(0, MAX_LENGTH) : fallback;

// Only allow site-relative paths and http(s) URLs, so a typo can't inject a javascript: URL
const url = (value, fallback) => {
    const v = text(value, '');
    if (!v) return fallback;
    if (v.startsWith('/') && !v.startsWith('//')) return v;
    try {
        const parsed = new URL(v);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : fallback;
    } catch {
        return fallback;
    }
};

// Footer GitHub link: the project repo by default, any http(s) URL, or hidden with "none"
const githubUrl = (value) => {
    const v = text(value, '');
    if (/^(none|off|false|hide)$/i.test(v)) return '';
    const result = url(v, DEFAULTS.githubUrl);
    return result.startsWith('/') ? DEFAULTS.githubUrl : result;
};

// Footer website link: only full http(s) URLs; anything else leaves it hidden
const websiteUrl = (value) => {
    const result = url(value, '');
    return result.startsWith('/') ? '' : result;
};

export function getBrand(env = {}) {
    const name = text(env.BRAND_NAME, DEFAULTS.name);
    return {
        name,
        title: name ? `${name} | CS2 Map Veto` : 'CS2 Map Veto',
        logoUrl: url(env.BRAND_LOGO_URL, DEFAULTS.logoUrl),
        footer: text(env.BRAND_FOOTER, name || DEFAULTS.footer),
        description: text(env.BRAND_DESCRIPTION, DEFAULTS.description),
        finishedMessage: text(env.BRAND_FINISHED_MESSAGE, DEFAULTS.finishedMessage),
        githubUrl: githubUrl(env.BRAND_GITHUB_URL),
        websiteUrl: websiteUrl(env.BRAND_WEBSITE_URL)
    };
}

const escapeHtml = (s) => String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// Rewrites the app's index.html: title, favicon, meta/Open Graph tags, and a
// window.__BRAND__ object the React app reads on startup.
export function brandHtml(response, brand, requestUrl) {
    const absoluteLogo = new URL(brand.logoUrl, requestUrl).href;
    const json = JSON.stringify(brand).replace(/</g, '\\u003c');
    const head = [
        `<meta property="og:type" content="website">`,
        `<meta property="og:title" content="${escapeHtml(brand.title)}">`,
        `<meta property="og:description" content="${escapeHtml(brand.description)}">`,
        `<meta property="og:image" content="${escapeHtml(absoluteLogo)}">`,
        `<meta name="twitter:card" content="summary">`,
        `<script>window.__BRAND__=${json};</script>`
    ].join('');

    return new HTMLRewriter()
        .on('title', { element(el) { el.setInnerContent(brand.title); } })
        .on('meta[name="description"]', { element(el) { el.setAttribute('content', brand.description); } })
        .on('link[rel="icon"]', { element(el) { el.setAttribute('href', brand.logoUrl); el.removeAttribute('type'); } })
        .on('link[rel="apple-touch-icon"]', { element(el) { el.setAttribute('href', brand.logoUrl); } })
        .on('head', { element(el) { el.append(head, { html: true }); } })
        .transform(response);
}

export function manifest(brand) {
    return {
        short_name: brand.name || 'CS2 Veto',
        name: brand.title,
        icons: [{ src: brand.logoUrl, sizes: 'any' }],
        start_url: '/',
        display: 'standalone',
        theme_color: '#0a0a12',
        background_color: '#0a0a12'
    };
}
