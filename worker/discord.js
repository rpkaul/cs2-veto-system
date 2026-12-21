// Discord webhook helpers (uses fetch, works on Cloudflare Workers).

export function isValidDiscordWebhook(url) {
    if (!url || typeof url !== 'string') return false;
    try {
        const parsed = new URL(url);
        return parsed.protocol === 'https:' &&
            ['discord.com', 'discordapp.com', 'canary.discord.com', 'ptb.discord.com'].includes(parsed.hostname) &&
            parsed.pathname.startsWith('/api/webhooks/');
    } catch {
        return false;
    }
}

async function post(webhookUrl, payload) {
    const res = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    });
    if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`Webhook request failed with status ${res.status}: ${text}`);
    }
}

export async function testWebhook(webhookUrl, footerText = 'CS2 Map Veto') {
    if (!isValidDiscordWebhook(webhookUrl)) throw new Error('Invalid Discord webhook URL format');
    await post(webhookUrl, {
        embeds: [{
            title: 'Webhook test',
            description: 'This webhook is set up correctly. Veto results will be posted here.',
            color: 0x00ff00,
            timestamp: new Date().toISOString(),
            footer: { text: footerText }
        }]
    });
}

// Discord embed field values are limited to 1024 characters.
const MAX_FIELD = 1024 - 8; // room for the ``` code fence

export async function sendMatchComplete(webhookUrl, match, footerText = 'CS2 Map Veto') {
    if (!isValidDiscordWebhook(webhookUrl)) return;
    let vetoLogs = (match.logs || []).join('\n') || 'No veto actions recorded';
    if (vetoLogs.length > MAX_FIELD) vetoLogs = '…' + vetoLogs.slice(vetoLogs.length - MAX_FIELD + 1);
    await post(webhookUrl, {
        embeds: [{
            title: 'Map veto complete',
            description: `**${match.teamA}** vs **${match.teamB}**`,
            color: 0x00d4ff,
            fields: [
                { name: 'Format', value: String(match.format).toUpperCase(), inline: true },
                { name: 'Match ID', value: match.id, inline: true },
                { name: 'Veto summary', value: `\`\`\`\n${vetoLogs}\n\`\`\``, inline: false }
            ],
            timestamp: new Date().toISOString(),
            footer: { text: footerText }
        }]
    });
}
