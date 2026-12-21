// VetoHub Durable Object
// A single global instance that owns all veto rooms, users and settings.
//  - Realtime: hibernatable WebSockets, JSON messages shaped { e: eventName, d: data }
//  - Storage:  the Durable Object's built-in SQLite database
//  - Timers:   Durable Object alarms (survive restarts/hibernation)

import { DurableObject } from 'cloudflare:workers';
import { ALL_PERMISSIONS, DEFAULT_MAPS, WINGMAN_MAPS, SEQUENCES, VALID_TEAMS, VALID_ACTIONS, VALID_SIDES } from './constants.js';
import { randomHex, randomBit, randomPassword, signJwt, verifyJwt, hashPassword, verifyPassword } from './crypto.js';
import { isValidDiscordWebhook, sendMatchComplete, testWebhook } from './discord.js';
import { getBrand } from './brand.js';

const MAX_MESSAGE_CHARS = 900_000;   // Workers WebSocket messages are capped at 1 MiB
const MAX_LOGO_CHARS = 400_000;      // logos are resized client-side; keep rows well under SQLite's 2 MB limit
const MAX_NAME_CHARS = 64;
const TOKEN_TTL_SECONDS = 24 * 60 * 60;
const MIN_PASSWORD_LENGTH = 8;
const PASSWORD_ERROR = `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
const isStrongEnough = (pw) => typeof pw === 'string' && pw.length >= MIN_PASSWORD_LENGTH;

const CORS_HEADERS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization'
};

const json = (data, status = 200) => new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS }
});

const isValidSequence = (seq) => Array.isArray(seq) && seq.length > 0 && seq.length <= 50 &&
    seq.every(s => s && VALID_TEAMS.includes(s.t) && VALID_ACTIONS.includes(s.a));

const getTeamName = (room, t) => t === 'A' ? (room.teamA || 'Team A') : (t === 'B' ? (room.teamB || 'Team B') : 'System');

const cleanName = (s, fallback) => (typeof s === 'string' && s.trim()) ? s.trim().slice(0, MAX_NAME_CHARS) : fallback;

const cleanLogo = (logo) => {
    if (typeof logo !== 'string' || !logo) return null;
    if (logo.length > MAX_LOGO_CHARS) return null;
    if (logo.startsWith('data:image/') || /^https?:\/\//.test(logo)) return logo;
    return null;
};

const safeState = (room) => {
    const { keys, tempWebhookUrl, ...safe } = room;
    return safe;
};

const parseJSON = (s, fallback) => { try { return s == null ? fallback : JSON.parse(s); } catch { return fallback; } };

export class VetoHub extends DurableObject {
    constructor(ctx, env) {
        super(ctx, env);
        this.sql = ctx.storage.sql;
        this.rooms = new Map(); // in-memory cache; SQLite is the source of truth
        ctx.blockConcurrencyWhile(async () => {
            this.migrate();
            await this.seedDefaultAdmin();
        });
        // Answer client keep-alive pings without waking the object from hibernation
        ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"e":"ping"}', '{"e":"pong"}'));
    }

    // ==================== STORAGE ====================

    migrate() {
        this.sql.exec(`CREATE TABLE IF NOT EXISTS match_history (
            id TEXT PRIMARY KEY,
            date TEXT NOT NULL,
            teamA TEXT NOT NULL,
            teamB TEXT NOT NULL,
            teamALogo TEXT,
            teamBLogo TEXT,
            format TEXT NOT NULL,
            sequence TEXT NOT NULL,
            step INTEGER NOT NULL DEFAULT 0,
            maps TEXT NOT NULL,
            logs TEXT NOT NULL,
            finished INTEGER NOT NULL DEFAULT 0,
            lastPickedMap TEXT,
            playedMaps TEXT NOT NULL,
            useTimer INTEGER NOT NULL DEFAULT 0,
            ready TEXT NOT NULL,
            timerEndsAt INTEGER,
            timerDuration INTEGER NOT NULL DEFAULT 60,
            useCoinFlip INTEGER NOT NULL DEFAULT 0,
            coinFlip TEXT,
            keys_data TEXT NOT NULL,
            tempWebhookUrl TEXT
        )`);
        this.sql.exec('CREATE INDEX IF NOT EXISTS idx_match_finished_date ON match_history (finished, date)');
        this.sql.exec(`CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'admin',
            permissions TEXT NOT NULL DEFAULT '[]',
            must_change_password INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )`);
        this.sql.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)');
    }

    // Create the first super admin. The password comes from the ADMIN_PASSWORD secret
    // (asked for by the Deploy to Cloudflare button). If it's missing or too weak, a random
    // password is generated and written once to the Worker logs, and must be changed on first login.
    async seedDefaultAdmin() {
        const { count } = this.sql.exec('SELECT COUNT(*) AS count FROM users').one();
        if (count > 0) return;

        let password = typeof this.env.ADMIN_PASSWORD === 'string' ? this.env.ADMIN_PASSWORD.trim() : '';
        let generated = false;
        if (password.length < MIN_PASSWORD_LENGTH) {
            if (password) console.warn(`[SETUP] ADMIN_PASSWORD is shorter than ${MIN_PASSWORD_LENGTH} characters and was ignored.`);
            password = randomPassword();
            generated = true;
        }

        const now = new Date().toISOString();
        this.sql.exec(
            `INSERT INTO users (username, password_hash, role, permissions, must_change_password, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            'admin', await hashPassword(password), 'super_admin', JSON.stringify(ALL_PERMISSIONS), generated ? 1 : 0, now, now
        );

        if (generated) {
            console.log('════════════════════════════════════════════════════════');
            console.log(`[SETUP] Admin account created. Username: admin  Password: ${password}`);
            console.log('[SETUP] This password is shown only once. Change it after logging in at /admin.');
            console.log('════════════════════════════════════════════════════════');
        } else {
            console.log('[SETUP] Admin account created with the password from ADMIN_PASSWORD. Username: admin');
        }
    }

    getSetting(key) {
        const row = this.sql.exec('SELECT value FROM settings WHERE key = ?', key).toArray()[0];
        return row ? row.value : null;
    }

    setSetting(key, value) {
        this.sql.exec('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', key, value ?? null);
    }

    getJwtSecret() {
        if (this.env.JWT_SECRET) return this.env.JWT_SECRET;
        let secret = this.getSetting('jwt_secret');
        if (!secret) {
            secret = randomHex(32);
            this.setSetting('jwt_secret', secret);
        }
        return secret;
    }

    getMaps() {
        const maps = parseJSON(this.getSetting('maps'), null);
        return Array.isArray(maps) ? maps : DEFAULT_MAPS.map(m => ({ ...m }));
    }

    rowToRoom(row) {
        return {
            id: row.id,
            date: row.date,
            teamA: row.teamA,
            teamB: row.teamB,
            teamALogo: row.teamALogo,
            teamBLogo: row.teamBLogo,
            format: row.format,
            sequence: parseJSON(row.sequence, []),
            step: row.step,
            maps: parseJSON(row.maps, []),
            logs: parseJSON(row.logs, []),
            finished: row.finished === 1,
            lastPickedMap: row.lastPickedMap,
            playedMaps: parseJSON(row.playedMaps, []),
            useTimer: row.useTimer === 1,
            ready: parseJSON(row.ready, { A: false, B: false }),
            timerEndsAt: row.timerEndsAt,
            timerDuration: row.timerDuration || 60,
            useCoinFlip: row.useCoinFlip === 1,
            coinFlip: parseJSON(row.coinFlip, null),
            keys: parseJSON(row.keys_data, {}),
            tempWebhookUrl: row.tempWebhookUrl
        };
    }

    getRoom(id) {
        if (!id || typeof id !== 'string') return null;
        if (this.rooms.has(id)) return this.rooms.get(id);
        const row = this.sql.exec('SELECT * FROM match_history WHERE id = ?', id).toArray()[0];
        if (!row) return null;
        if (this.rooms.size > 500) this.rooms.clear();
        const room = this.rowToRoom(row);
        this.rooms.set(id, room);
        return room;
    }

    async saveRoom(room) {
        this.sql.exec(
            `INSERT OR REPLACE INTO match_history (
                id, date, teamA, teamB, teamALogo, teamBLogo, format,
                sequence, step, maps, logs, finished, lastPickedMap, playedMaps,
                useTimer, ready, timerEndsAt, timerDuration, useCoinFlip, coinFlip, keys_data, tempWebhookUrl
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            room.id, room.date, room.teamA, room.teamB, room.teamALogo || null, room.teamBLogo || null, room.format,
            JSON.stringify(room.sequence), room.step, JSON.stringify(room.maps), JSON.stringify(room.logs),
            room.finished ? 1 : 0, room.lastPickedMap || null, JSON.stringify(room.playedMaps),
            room.useTimer ? 1 : 0, JSON.stringify(room.ready), room.timerEndsAt || null,
            room.timerDuration || 60, room.useCoinFlip ? 1 : 0,
            room.coinFlip ? JSON.stringify(room.coinFlip) : null, JSON.stringify(room.keys),
            room.tempWebhookUrl || null
        );
        this.rooms.set(room.id, room);
        await this.scheduleAlarm();
    }

    // ==================== TIMERS (alarms) ====================

    async scheduleAlarm() {
        const row = this.sql.exec(
            'SELECT MIN(timerEndsAt) AS t FROM match_history WHERE finished = 0 AND useTimer = 1 AND timerEndsAt IS NOT NULL'
        ).one();
        if (row && row.t) await this.ctx.storage.setAlarm(row.t);
        else await this.ctx.storage.deleteAlarm();
    }

    async alarm() {
        const now = Date.now() + 250;
        const due = this.sql.exec(
            'SELECT id FROM match_history WHERE finished = 0 AND useTimer = 1 AND timerEndsAt IS NOT NULL AND timerEndsAt <= ?', now
        ).toArray();
        for (const { id } of due) {
            const room = this.getRoom(id);
            if (room && !room.finished && room.timerEndsAt && room.timerEndsAt <= now) {
                try { await this.handleAutoAction(room); } catch (e) { console.error('[ALARM] auto action failed', e); }
            }
        }
        await this.scheduleAlarm();
    }

    startTurnTimer(room) {
        if (!room || room.finished) return;
        room.timerEndsAt = Date.now() + (room.timerDuration || 60) * 1000;
    }

    // ==================== WEBSOCKETS ====================

    send(ws, e, d) {
        try { ws.send(JSON.stringify({ e, d })); } catch { /* socket closed */ }
    }

    sockets(exclude = null) {
        return this.ctx.getWebSockets().filter(ws => ws !== exclude);
    }

    roomOf(ws) {
        try { return (ws.deserializeAttachment() || {}).room || null; } catch { return null; }
    }

    broadcastAll(e, d, exclude = null) {
        for (const ws of this.sockets(exclude)) this.send(ws, e, d);
    }

    broadcastRoom(roomId, e, d, exclude = null) {
        for (const ws of this.sockets(exclude)) if (this.roomOf(ws) === roomId) this.send(ws, e, d);
    }

    broadcastUserCount(exclude = null) {
        this.broadcastAll('user_count', this.sockets(exclude).length, exclude);
    }

    broadcastRoomUserCount(roomId, exclude = null) {
        const count = this.sockets(exclude).filter(ws => this.roomOf(ws) === roomId).length;
        this.broadcastRoom(roomId, 'room_user_count', { roomId, count }, exclude);
    }

    emitState(room) {
        this.broadcastRoom(room.id, 'update_state', safeState(room));
    }

    async fetch(request) {
        const url = new URL(request.url);

        if (url.pathname === '/ws') {
            if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
            const pair = new WebSocketPair();
            const [client, server] = Object.values(pair);
            this.ctx.acceptWebSocket(server);
            server.serializeAttachment({ room: null });
            this.broadcastUserCount();
            return new Response(null, { status: 101, webSocket: client });
        }

        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });

        try {
            return await this.handleApi(request, url);
        } catch (e) {
            console.error('[API] error', e);
            return json({ error: 'Internal server error' }, 500);
        }
    }

    async webSocketMessage(ws, message) {
        if (typeof message !== 'string' || message.length > MAX_MESSAGE_CHARS) return;
        const msg = parseJSON(message, null);
        if (!msg || typeof msg.e !== 'string') return;
        const d = (msg.d && typeof msg.d === 'object') ? msg.d : {};
        const handlers = {
            create_match: this.onCreateMatch,
            join_room: this.onJoinRoom,
            team_ready: this.onTeamReady,
            coin_call: this.onCoinCall,
            coin_decision: this.onCoinDecision,
            action: this.onAction,
            admin_reset_match: this.onAdminReset,
            admin_undo_step: this.onAdminUndo
        };
        const handler = handlers[msg.e];
        if (!handler) return;
        try {
            await handler.call(this, ws, d);
        } catch (e) {
            console.error(`[WS] ${msg.e} failed`, e);
            this.send(ws, 'error', 'Server error');
        }
    }

    async webSocketClose(ws, code) {
        const roomId = this.roomOf(ws);
        try { ws.close(code === 1005 || code === 1006 ? 1000 : code, 'closed'); } catch { /* already closed */ }
        if (roomId) this.broadcastRoomUserCount(roomId, ws);
        this.broadcastUserCount(ws);
    }

    async webSocketError(ws) {
        await this.webSocketClose(ws, 1011);
    }

    // ==================== AUTH ====================

    async verifyTokenUser(token) {
        const payload = await verifyJwt(token, this.getJwtSecret());
        if (!payload) return null;
        const user = this.getUserById(payload.id);
        if (!user) return null;
        return { id: user.id, username: user.username, role: user.role, permissions: user.permissions || [] };
    }

    userHasPermission(user, permission) {
        if (!user) return false;
        if (user.role === 'super_admin') return true;
        return Array.isArray(user.permissions) && user.permissions.includes(permission);
    }

    issueToken(user) {
        return signJwt({ id: user.id, username: user.username, role: user.role }, this.getJwtSecret(), TOKEN_TTL_SECONDS);
    }

    userFromRow(row) {
        if (!row) return null;
        return { ...row, permissions: parseJSON(row.permissions, []), must_change_password: row.must_change_password === 1 };
    }

    getUserByUsername(username) {
        return this.userFromRow(this.sql.exec('SELECT * FROM users WHERE username = ?', String(username)).toArray()[0]);
    }

    getUserById(id) {
        if (typeof id !== 'number' || !Number.isFinite(id)) return null;
        return this.userFromRow(this.sql.exec('SELECT * FROM users WHERE id = ?', id).toArray()[0]);
    }

    // ==================== REST API ====================

    async handleApi(request, url) {
        const path = url.pathname;
        const method = request.method;
        const body = (method === 'POST' || method === 'PUT') ? await request.json().catch(() => ({})) : {};

        const authHeader = request.headers.get('Authorization') || '';
        const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
        let cachedUser;
        const auth = async () => {
            if (cachedUser === undefined) cachedUser = token ? await this.verifyTokenUser(token) : null;
            return cachedUser;
        };
        const requireAuth = async () => (await auth()) ? null : json({ error: 'Authentication required' }, 401);
        const requirePerm = async (perm) => {
            const user = await auth();
            if (!user) return json({ error: 'Authentication required' }, 401);
            if (!this.userHasPermission(user, perm)) return json({ error: 'Permission denied' }, 403);
            return null;
        };
        const requireSuper = async () => {
            const user = await auth();
            if (!user) return json({ error: 'Authentication required' }, 401);
            if (user.role !== 'super_admin') return json({ error: 'Super admin access required' }, 403);
            return null;
        };

        // ---------- public ----------
        if (path === '/api/health' && method === 'GET') {
            return json({ status: 'ok', database: 'connected', timestamp: new Date().toISOString() });
        }

        if (path === '/api/maps' && method === 'GET') {
            // ?mode=wingman returns the fixed Wingman pool; otherwise the editable 5v5 pool
            if (url.searchParams.get('mode') === 'wingman') return json(WINGMAN_MAPS);
            return json(this.getMaps());
        }

        if (path === '/api/history' && method === 'GET') {
            const page = Math.max(1, parseInt(url.searchParams.get('page')) || 1);
            const limit = Math.min(50, Math.max(1, parseInt(url.searchParams.get('limit')) || 10));
            const { total } = this.sql.exec('SELECT COUNT(*) AS total FROM match_history WHERE finished = 1').one();
            const rows = this.sql.exec(
                'SELECT * FROM match_history WHERE finished = 1 ORDER BY date DESC LIMIT ? OFFSET ?', limit, (page - 1) * limit
            ).toArray();
            const matches = rows.map(r => {
                const { keys, tempWebhookUrl, ...safe } = this.rowToRoom(r);
                return safe;
            });
            return json({ matches, totalMatches: total, totalPages: Math.ceil(total / limit), currentPage: page });
        }

        // ---------- auth ----------
        if (path === '/api/auth/login' && method === 'POST') {
            const { username, password } = body;
            if (!username || !password) return json({ error: 'Username and password required' }, 400);
            const user = this.getUserByUsername(username);
            if (!user || !(await verifyPassword(String(password), user.password_hash))) {
                return json({ error: 'Invalid username or password' }, 401);
            }
            return json({
                token: await this.issueToken(user),
                user: { id: user.id, username: user.username, role: user.role, permissions: user.permissions, must_change_password: user.must_change_password }
            });
        }

        if (path === '/api/auth/change-password' && method === 'POST') {
            const denied = await requireAuth(); if (denied) return denied;
            const { currentPassword, newPassword } = body;
            if (!isStrongEnough(newPassword)) return json({ error: PASSWORD_ERROR }, 400);
            const user = this.getUserById((await auth()).id);
            if (!user) return json({ error: 'User not found' }, 404);
            if (!user.must_change_password) {
                if (!currentPassword) return json({ error: 'Current password required' }, 400);
                if (!(await verifyPassword(String(currentPassword), user.password_hash))) return json({ error: 'Current password is incorrect' }, 401);
            }
            this.sql.exec('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?',
                await hashPassword(newPassword), new Date().toISOString(), user.id);
            return json({ success: true, token: await this.issueToken(user), message: 'Password changed successfully' });
        }

        if (path === '/api/auth/me' && method === 'GET') {
            const denied = await requireAuth(); if (denied) return denied;
            const user = this.getUserById((await auth()).id);
            if (!user) return json({ error: 'User not found' }, 404);
            return json({ id: user.id, username: user.username, role: user.role, permissions: user.permissions, must_change_password: user.must_change_password });
        }

        // ---------- user management (super_admin) ----------
        if (path === '/api/admin/permissions' && method === 'GET') {
            const denied = await requireSuper(); if (denied) return denied;
            return json(ALL_PERMISSIONS);
        }

        if (path === '/api/admin/users' && method === 'GET') {
            const denied = await requireSuper(); if (denied) return denied;
            const rows = this.sql.exec('SELECT id, username, role, permissions, must_change_password, created_at, updated_at FROM users ORDER BY created_at ASC').toArray();
            return json(rows.map(r => this.userFromRow(r)));
        }

        if (path === '/api/admin/users' && method === 'POST') {
            const denied = await requireSuper(); if (denied) return denied;
            const { username, password, role, permissions } = body;
            if (!username || !password) return json({ error: 'Username and password required' }, 400);
            if (typeof username !== 'string' || username.length < 3) return json({ error: 'Username must be at least 3 characters' }, 400);
            if (!isStrongEnough(password)) return json({ error: PASSWORD_ERROR }, 400);
            if (role && !['admin', 'super_admin'].includes(role)) return json({ error: 'Invalid role. Must be admin or super_admin' }, 400);
            const perms = Array.isArray(permissions) ? permissions.filter(p => ALL_PERMISSIONS.includes(p)) : [];
            if (this.getUserByUsername(username)) return json({ error: 'Username already exists' }, 400);
            const now = new Date().toISOString();
            const cursor = this.sql.exec(
                `INSERT INTO users (username, password_hash, role, permissions, must_change_password, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
                username, await hashPassword(password), role || 'admin', JSON.stringify(perms), 1, now, now
            );
            const { id } = cursor.one();
            return json({ success: true, user: { id, username, role: role || 'admin', permissions: perms } });
        }

        const userMatch = path.match(/^\/api\/admin\/users\/(\d+)(\/reset-password)?$/);
        if (userMatch) {
            const denied = await requireSuper(); if (denied) return denied;
            const me = await auth();
            const userId = parseInt(userMatch[1], 10);
            const target = this.getUserById(userId);

            if (userMatch[2] && method === 'POST') {
                const { newPassword } = body;
                if (!isStrongEnough(newPassword)) return json({ error: PASSWORD_ERROR }, 400);
                if (!target) return json({ error: 'User not found' }, 404);
                this.sql.exec('UPDATE users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?',
                    await hashPassword(newPassword), new Date().toISOString(), userId);
                return json({ success: true });
            }

            if (!userMatch[2] && method === 'PUT') {
                const { role, permissions } = body;
                if (userId === me.id && role && role !== 'super_admin') return json({ error: 'Cannot demote yourself' }, 400);
                if (role !== undefined && !['admin', 'super_admin'].includes(role)) return json({ error: 'Invalid role' }, 400);
                if (!target) return json({ error: 'User not found' }, 404);
                const newRole = role !== undefined ? role : target.role;
                const newPerms = Array.isArray(permissions) ? permissions.filter(p => ALL_PERMISSIONS.includes(p)) : target.permissions;
                this.sql.exec('UPDATE users SET role = ?, permissions = ?, updated_at = ? WHERE id = ?',
                    newRole, JSON.stringify(newPerms), new Date().toISOString(), userId);
                return json({ success: true });
            }

            if (!userMatch[2] && method === 'DELETE') {
                if (userId === me.id) return json({ error: 'Cannot delete yourself' }, 400);
                if (!target) return json({ error: 'User not found' }, 404);
                this.sql.exec('DELETE FROM users WHERE id = ?', userId);
                return json({ success: true });
            }
        }

        // ---------- admin: matches, maps, webhook ----------
        if (path === '/api/admin/history' && method === 'POST') {
            const denied = await requireAuth(); if (denied) return denied;
            const rows = this.sql.exec('SELECT * FROM match_history ORDER BY date DESC').toArray();
            return json(rows.map(r => this.rowToRoom(r)));
        }

        if (path === '/api/admin/delete' && method === 'POST') {
            const denied = await requirePerm('delete_match'); if (denied) return denied;
            if (typeof body.id === 'string') {
                this.sql.exec('DELETE FROM match_history WHERE id = ?', body.id);
                this.rooms.delete(body.id);
                await this.scheduleAlarm();
            }
            return json({ success: true });
        }

        if (path === '/api/admin/reset' && method === 'POST') {
            const denied = await requirePerm('nuke_history'); if (denied) return denied;
            this.sql.exec('DELETE FROM match_history');
            this.rooms.clear();
            await this.scheduleAlarm();
            return json({ success: true });
        }

        if (path === '/api/admin/maps/get' && method === 'POST') {
            const denied = await requireAuth(); if (denied) return denied;
            return json(this.getMaps());
        }

        if (path === '/api/admin/maps/update' && method === 'POST') {
            const denied = await requirePerm('manage_maps'); if (denied) return denied;
            if (!Array.isArray(body.maps)) return json({ error: 'Invalid Data' }, 400);
            const maps = body.maps
                .filter(m => m && typeof m.name === 'string' && m.name.trim())
                .map(m => ({ name: m.name.trim().slice(0, MAX_NAME_CHARS), customImage: typeof m.customImage === 'string' && m.customImage.trim() ? m.customImage.trim() : null }));
            this.setSetting('maps', JSON.stringify(maps));
            return json({ success: true, maps });
        }

        if (path === '/api/admin/webhook/get' && method === 'POST') {
            const denied = await requireAuth(); if (denied) return denied;
            return json({ webhookUrl: this.getSetting('admin_webhook') || '' });
        }

        if (path === '/api/admin/webhook/set' && method === 'POST') {
            const denied = await requirePerm('manage_webhook'); if (denied) return denied;
            const { webhookUrl } = body;
            if (webhookUrl && !isValidDiscordWebhook(webhookUrl)) return json({ error: 'Invalid Discord webhook URL' }, 400);
            this.setSetting('admin_webhook', webhookUrl || '');
            return json({ success: true });
        }

        if (path === '/api/admin/webhook/test' && method === 'POST') {
            const denied = await requirePerm('manage_webhook'); if (denied) return denied;
            if (!body.webhookUrl) return json({ error: 'Webhook URL required' }, 400);
            try {
                await testWebhook(body.webhookUrl, this.brandName());
                return json({ success: true, message: 'Webhook test successful' });
            } catch (e) {
                return json({ error: e.message || 'Webhook test failed' }, 500);
            }
        }

        return json({ error: 'Not found' }, 404);
    }

    // ==================== VETO LOGIC ====================

    // Footer text for Discord messages
    brandName() {
        return getBrand(this.env).name || 'CS2 Map Veto';
    }

    async notifyMatchComplete(room) {
        const targets = [this.getSetting('admin_webhook'), room.tempWebhookUrl].filter(Boolean);
        await Promise.all(targets.map(url => sendMatchComplete(url, room, this.brandName()).catch(e => console.error('[WEBHOOK]', e.message))));
    }

    checkMatchEnd(room) {
        while (!room.finished) {
            if (room.step >= room.sequence.length) {
                room.finished = true;
                const d = room.maps.find(m => m.status === 'available');
                if (d) { d.status = 'decider'; room.playedMaps.push(d.name); }
                break;
            }
            const nextStep = room.sequence[room.step];
            if (nextStep && nextStep.a === 'knife') {
                const d = room.maps.find(m => m.status === 'available');
                if (d) { d.status = 'decider'; d.side = 'Knife'; room.playedMaps.push(d.name); room.logs.push(`[DECIDER] ${d.name} (Knife for Side)`); }
                room.finished = true;
            }
            break;
        }
    }

    async handleAutoAction(room) {
        const step = room.sequence[room.step];
        if (!step) { room.timerEndsAt = null; await this.saveRoom(room); return; }
        const teamName = getTeamName(room, step.t);

        if (step.a === 'ban' || step.a === 'pick') {
            const availableMaps = room.maps.filter(m => m.status === 'available');
            if (availableMaps.length > 0) {
                const randomMap = availableMaps[Math.floor(Math.random() * availableMaps.length)];
                if (step.a === 'ban') {
                    randomMap.status = 'banned';
                    room.logs.push(`[AUTO-BAN] ${teamName} banned ${randomMap.name} (Timeout)`);
                } else {
                    randomMap.status = 'picked';
                    randomMap.pickedBy = step.t;
                    room.lastPickedMap = randomMap.name;
                    room.playedMaps.push(randomMap.name);
                    room.logs.push(`[AUTO-PICK] ${teamName} picked ${randomMap.name} (Timeout)`);
                }
            }
        } else if (step.a === 'side') {
            let target = room.lastPickedMap;
            if (!target) { const d = room.maps.find(m => m.status === 'available'); if (d) target = d.name; }
            const map = room.maps.find(m => m.name === target);
            if (map) {
                const randomSide = randomBit() ? 'CT' : 'T';
                map.side = randomSide;
                const lastLog = room.logs[room.logs.length - 1];
                if (lastLog && lastLog.includes(`picked ${target}`)) {
                    room.logs[room.logs.length - 1] = `${lastLog} (${teamName} chose ${randomSide} side for ${target})`;
                } else {
                    room.logs.push(`[AUTO-SIDE] ${teamName} chose ${randomSide} for ${target} (Timeout)`);
                }
                room.lastPickedMap = null;
            }
        }
        // Always advance so a turn with nothing to act on can't loop forever
        room.step++;

        this.checkMatchEnd(room);
        if (room.finished) room.timerEndsAt = null;
        else this.startTurnTimer(room);
        await this.saveRoom(room);
        this.emitState(room);
        if (room.finished) await this.notifyMatchComplete(room);
    }

    async onCreateMatch(ws, p) {
        const { format, customMapNames, customSequence, useTimer, useCoinFlip, timerDuration, tempWebhookUrl } = p;
        if (typeof format !== 'string') return this.send(ws, 'error', 'Invalid format');

        let finalSequence;
        if (format === 'custom') {
            if (!isValidSequence(customSequence)) return this.send(ws, 'error', 'Invalid custom sequence');
            if (!Array.isArray(customMapNames) || customMapNames.length === 0 || customMapNames.length > 50 ||
                !customMapNames.every(n => typeof n === 'string' && n.trim())) {
                return this.send(ws, 'error', 'Invalid custom map list');
            }
            finalSequence = customSequence.map(s => ({ t: s.t, a: s.a }));
        } else if (SEQUENCES[format]) {
            finalSequence = SEQUENCES[format];
        } else {
            return this.send(ws, 'error', 'Unknown format');
        }

        if (tempWebhookUrl && !isValidDiscordWebhook(tempWebhookUrl)) return this.send(ws, 'error', 'Invalid Discord webhook URL');

        const blank = (name, customImage = null) => ({ name, customImage, status: 'available', pickedBy: null, side: null });
        const activeMaps = this.getMaps();
        let finalMaps;
        if (format.startsWith('wingman')) {
            finalMaps = WINGMAN_MAPS.map(m => blank(m.name));
        } else if (format === 'custom') {
            finalMaps = [...new Set(customMapNames.map(n => n.trim().slice(0, MAX_NAME_CHARS)))].map(name => {
                const existing = activeMaps.find(m => m.name === name);
                return blank(name, existing ? (existing.customImage || null) : null);
            });
        } else {
            finalMaps = activeMaps.map(m => blank(m.name, m.customImage || null));
        }

        const room = {
            id: randomHex(6),
            date: new Date().toISOString(),
            keys: { admin: randomHex(8), A: randomHex(8), B: randomHex(8) },
            teamA: cleanName(p.teamA, 'Team A'),
            teamB: cleanName(p.teamB, 'Team B'),
            teamALogo: cleanLogo(p.teamALogo),
            teamBLogo: cleanLogo(p.teamBLogo),
            format, sequence: finalSequence, step: 0, maps: finalMaps,
            logs: [], finished: false, lastPickedMap: null, playedMaps: [],
            useTimer: !!useTimer, ready: { A: false, B: false }, timerEndsAt: null,
            timerDuration: useTimer ? Math.min(600, Math.max(10, parseInt(timerDuration) || 60)) : 60,
            useCoinFlip: !!useCoinFlip,
            coinFlip: useCoinFlip ? { status: 'waiting_call', winner: null, result: null } : null,
            tempWebhookUrl: tempWebhookUrl || null
        };
        await this.saveRoom(room);
        this.send(ws, 'match_created', { roomId: room.id, keys: room.keys });
    }

    async onJoinRoom(ws, { roomId, key }) {
        const room = this.getRoom(roomId);
        if (!room) return this.send(ws, 'error', 'Match not found');

        const previous = this.roomOf(ws);
        if (previous !== roomId) {
            ws.serializeAttachment({ room: roomId });
            if (previous) this.broadcastRoomUserCount(previous);
        }
        this.broadcastRoomUserCount(roomId);

        let role = 'viewer';
        if (key && key === room.keys.admin) role = 'admin';
        else if (key && key === room.keys.A) role = 'A';
        else if (key && key === room.keys.B) role = 'B';
        this.send(ws, 'role_assigned', role);
        this.send(ws, 'update_state', safeState(room));
    }

    async onTeamReady(ws, { roomId, key }) {
        const room = this.getRoom(roomId);
        if (!room || room.finished || !room.useTimer || !key) return;
        const role = key === room.keys.A ? 'A' : (key === room.keys.B ? 'B' : null);
        if (!role || room.ready[role]) return;
        room.ready[role] = true;
        room.logs.push(`[READY] ${getTeamName(room, role)} is Ready`);
        const coinFlipDone = !room.useCoinFlip || (room.coinFlip && room.coinFlip.status === 'done');
        if (room.ready.A && room.ready.B && coinFlipDone) {
            room.logs.push(`[SYSTEM] Both teams ready! Timer started.`);
            this.startTurnTimer(room);
        }
        await this.saveRoom(room);
        this.emitState(room);
    }

    async onCoinCall(ws, { roomId, call, key }) {
        const room = this.getRoom(roomId);
        if (!room || !room.useCoinFlip || !room.coinFlip || room.coinFlip.status !== 'waiting_call') return;
        if (!key || key !== room.keys.A) return;
        if (call !== 'heads' && call !== 'tails') return;

        const result = randomBit() ? 'heads' : 'tails';
        const winner = call === result ? 'A' : 'B';
        room.coinFlip.result = result;
        room.coinFlip.winner = winner;
        room.coinFlip.status = 'deciding';
        room.logs.push(`[COIN] ${room.teamA} called ${call.toUpperCase()}. Result: ${result.toUpperCase()}. Winner: ${getTeamName(room, winner)}`);
        await this.saveRoom(room);
        this.emitState(room);
    }

    async onCoinDecision(ws, { roomId, decision, key }) {
        const room = this.getRoom(roomId);
        if (!room || !room.useCoinFlip || !room.coinFlip || room.coinFlip.status !== 'deciding') return;
        if (decision !== 'first' && decision !== 'second') return;
        const winner = room.coinFlip.winner;
        if (!key || key !== room.keys[winner]) return;

        // Default: A starts. Swap if A defers, or if B chooses to start.
        const swap = (winner === 'A' && decision === 'second') || (winner === 'B' && decision === 'first');
        if (swap) {
            room.sequence = room.sequence.map(s => s.t === 'A' ? { ...s, t: 'B' } : (s.t === 'B' ? { ...s, t: 'A' } : s));
        }
        const winnerName = getTeamName(room, winner);
        room.logs.push(decision === 'first' ? `[COIN] ${winnerName} chose to start first.` : `[COIN] ${winnerName} chose to let opponent start.`);
        room.coinFlip.status = 'done';
        if (room.useTimer && room.ready.A && room.ready.B) this.startTurnTimer(room);
        await this.saveRoom(room);
        this.emitState(room);
    }

    async onAction(ws, { roomId, data, key }) {
        const room = this.getRoom(roomId);
        if (!room || room.finished) return;
        if (room.useTimer && (!room.ready.A || !room.ready.B)) return;
        if (room.useCoinFlip && (!room.coinFlip || room.coinFlip.status !== 'done')) return;

        const currentStep = room.sequence[room.step];
        if (!currentStep) return;
        // Only the acting team (or the match admin) may act; 'System' steps are admin-only
        const isMatchAdmin = !!key && key === room.keys.admin;
        const isActingTeam = !!key && currentStep.t !== 'System' && key === room.keys[currentStep.t];
        if (!isMatchAdmin && !isActingTeam) return;
        const teamName = getTeamName(room, currentStep.t);

        if (currentStep.a === 'ban' || currentStep.a === 'pick') {
            const map = room.maps.find(m => m.name === data);
            if (!map || map.status !== 'available') return;
            if (currentStep.a === 'ban') {
                map.status = 'banned';
                room.logs.push(`[BAN] ${teamName} banned ${map.name}`);
            } else {
                map.status = 'picked';
                map.pickedBy = currentStep.t;
                room.lastPickedMap = map.name;
                room.playedMaps.push(map.name);
                room.logs.push(`[PICK] ${teamName} picked ${map.name}`);
            }
            room.step++;
        } else if (currentStep.a === 'side') {
            if (!VALID_SIDES.includes(data)) return;
            let target = room.lastPickedMap;
            if (!target) { const d = room.maps.find(m => m.status === 'available'); if (d) target = d.name; }
            const map = room.maps.find(m => m.name === target);
            if (!map) return;
            map.side = data;
            const lastLog = room.logs[room.logs.length - 1];
            if (lastLog && lastLog.includes(`picked ${target}`)) {
                room.logs[room.logs.length - 1] = `${lastLog} (${teamName} chose ${data} side for ${target})`;
            } else {
                room.logs.push(`[SIDE] ${teamName} chose ${data} side for ${target}`);
            }
            room.lastPickedMap = null;
            room.step++;
        } else {
            return;
        }

        // Check for match end BEFORE restarting the timer so finished matches don't keep a countdown
        this.checkMatchEnd(room);
        room.timerEndsAt = null;
        if (room.useTimer && !room.finished && room.ready.A && room.ready.B) this.startTurnTimer(room);

        await this.saveRoom(room);
        this.emitState(room);
        if (room.finished) await this.notifyMatchComplete(room);
    }

    async onAdminReset(ws, { roomId, token }) {
        const user = await this.verifyTokenUser(token);
        if (!this.userHasPermission(user, 'reset_match')) return this.send(ws, 'error', 'Permission denied');
        const room = this.getRoom(roomId);
        if (!room) return;
        room.step = 0;
        room.logs = ['[ADMIN] Match reset by Admin'];
        room.finished = false;
        room.lastPickedMap = null;
        room.playedMaps = [];
        room.timerEndsAt = null;
        room.ready = { A: false, B: false };
        if (!room.timerDuration) room.timerDuration = 60;
        room.coinFlip = room.useCoinFlip ? { status: 'waiting_call', winner: null, result: null } : null;
        room.maps.forEach(m => { m.status = 'available'; m.pickedBy = null; m.side = null; });
        await this.saveRoom(room);
        this.emitState(room);
    }

    async onAdminUndo(ws, { roomId, token }) {
        const user = await this.verifyTokenUser(token);
        if (!this.userHasPermission(user, 'reset_match')) return this.send(ws, 'error', 'Permission denied');
        const room = this.getRoom(roomId);
        if (!room || room.step === 0) return;
        room.timerEndsAt = null;

        // Find which map a log line refers to by the text after the action verb.
        // Longest names first, so team names containing a map name don't confuse it.
        const findMapInLog = (log, verbs) => {
            const byLength = [...room.maps].sort((a, b) => b.name.length - a.name.length);
            return byLength.find(m => verbs.some(v => log.includes(`${v} ${m.name}`))) || null;
        };

        // 1) If the match is finished, undo the automatic decider first
        if (room.finished) {
            room.finished = false;
            room.maps.forEach(m => {
                if (m.status === 'decider') {
                    m.status = 'available';
                    if (m.side === 'Knife') m.side = null;
                    room.playedMaps = room.playedMaps.filter(p => p !== m.name);
                }
            });
            const last = room.logs[room.logs.length - 1];
            // The knife decider doesn't consume a step: drop its log, then undo the action that triggered it
            if (last && last.startsWith('[DECIDER]')) room.logs.pop();
        }

        const lastLog = room.logs[room.logs.length - 1];
        if (lastLog) {
            room.step--;
            const combinedSide = lastLog.match(/^(.*) \((.*) chose (CT|T) side for (.+)\)$/);
            if (combinedSide) {
                // "[PICK] X picked Map (Y chose CT side for Map)" -> remove only the side part
                const map = room.maps.find(m => m.name === combinedSide[4]);
                if (map) map.side = null;
                room.logs[room.logs.length - 1] = combinedSide[1];
                room.lastPickedMap = combinedSide[4];
            } else if (lastLog.startsWith('[BAN]') || lastLog.startsWith('[AUTO-BAN]')) {
                room.logs.pop();
                const map = findMapInLog(lastLog, ['banned']);
                if (map) map.status = 'available';
            } else if (lastLog.startsWith('[PICK]') || lastLog.startsWith('[AUTO-PICK]')) {
                room.logs.pop();
                const map = findMapInLog(lastLog, ['picked']);
                if (map) {
                    map.status = 'available';
                    map.pickedBy = null;
                    map.side = null;
                    room.playedMaps = room.playedMaps.filter(p => p !== map.name);
                }
                room.lastPickedMap = null;
            } else if (lastLog.startsWith('[SIDE]') || lastLog.startsWith('[AUTO-SIDE]')) {
                room.logs.pop();
                const map = findMapInLog(lastLog, ['side for', 'for']);
                if (map) {
                    map.side = null;
                    room.lastPickedMap = map.status === 'picked' ? map.name : null;
                }
            } else {
                room.step++; // not an undoable action (e.g. [READY]/[COIN])
            }
        }

        if (room.useTimer && room.ready.A && room.ready.B && !room.finished) this.startTurnTimer(room);
        await this.saveRoom(room);
        this.emitState(room);
    }
}
