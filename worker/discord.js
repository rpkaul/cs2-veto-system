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

export async function testWebhook(webhookUrl) {
    if (!isValidDiscordWebhook(webhookUrl)) throw new Error('Invalid Discord webhook URL format');
    await post(webhookUrl, {
        embeds: [{
            title: '✅ Webhook Test Successful',
            description: 'Your Discord webhook is properly configured and working!',
            color: 0x00ff00,
            timestamp: new Date().toISOString(),
            footer: { text: 'CS2 Map Veto Bot' }
        }]
    });
}

// Discord embed field values are limited to 1024 characters.
const MAX_FIELD = 1024 - 8; // room for the ``` code fence

export async function sendMatchComplete(webhookUrl, match) {
    if (!isValidDiscordWebhook(webhookUrl)) return;
    let vetoLogs = (match.logs || []).join('\n') || 'No veto actions recorded';
    if (vetoLogs.length > MAX_FIELD) vetoLogs = '…' + vetoLogs.slice(vetoLogs.length - MAX_FIELD + 1);
    await post(webhookUrl, {
        embeds: [{
            title: '🏁 CS2 Map Veto Complete',
            description: `**${match.teamA}** vs **${match.teamB}**`,
            color: 0x00d4ff,
            fields: [
                { name: 'Format', value: String(match.format).toUpperCase(), inline: true },
                { name: 'Match ID', value: match.id, inline: true },
                { name: '📋 Veto Summary', value: `\`\`\`\n${vetoLogs}\n\`\`\``, inline: false }
            ],
            timestamp: new Date().toISOString(),
            footer: { text: 'CS2 Map Veto Bot' }
        }]
    });
}
