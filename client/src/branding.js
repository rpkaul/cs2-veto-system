// Branding comes from the Worker, which injects window.__BRAND__ into index.html
// based on the BRAND_* variables of the deployment. These defaults are used when
// running the React dev server on its own.

const DEFAULTS = {
    name: '',
    title: 'CS2 Map Veto',
    logoUrl: '/brand/logo.svg',
    footer: 'CS2 Map Veto',
    description: 'Real-time map veto for Counter-Strike 2 matches.',
    finishedMessage: 'VETO COMPLETED',
    githubUrl: 'https://github.com/rpkaul/cs2-veto-system',
    websiteUrl: ''
};

const injected = (typeof window !== 'undefined' && window.__BRAND__) || {};

const BRAND = Object.freeze({ ...DEFAULTS, ...injected });

export default BRAND;
