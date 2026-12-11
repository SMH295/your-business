import { env } from "cloudflare:workers";
import { DUMMY_HASH, hashPassword, newToken, newUserId, sha256, verifyPassword } from "./crypto.ts";

const DAY = 86_400_000;
const SESSION_TTL = 180 * DAY;
const MAX_FAILED = 5;
const LOCK_MS = 15 * 60_000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EVENT_NAME_RE = /^[a-z0-9_]{1,40}$/;

type User = { id: string; email: string; password_hash: string; device_id: string; failed_logins: number; locked_until: number };

class HttpError extends Error {
	constructor(public status: number, public code: string) { super(code); }
}

const json = (data: unknown, status = 200) =>
	new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

async function body(req: Request): Promise<Record<string, unknown>> {
	try {
		const b = await req.json();
		if (b && typeof b === "object" && !Array.isArray(b)) return b as Record<string, unknown>;
	} catch {}
	throw new HttpError(400, "invalid_body");
}

const str = (v: unknown, max = 200) => (typeof v === "string" && v.length <= max ? v : "");
const cleanEmail = (v: unknown) => {
	const e = str(v, 254).trim().toLowerCase();
	if (!EMAIL_RE.test(e)) throw new HttpError(400, "invalid_email");
	return e;
};
// Misma clave para todas las variantes que llegan al mismo buzón:
// "+alias" en cualquier proveedor; puntos y googlemail.com en Gmail.
const emailKey = (email: string) => {
	const at = email.lastIndexOf("@");
	let local = email.slice(0, at).split("+")[0];
	let domain = email.slice(at + 1);
	if (domain === "gmail.com" || domain === "googlemail.com") {
		local = local.replaceAll(".", "");
		domain = "gmail.com";
	}
	return `${local}@${domain}`;
};
const checkPassword = (v: unknown) => {
	const p = str(v, 200);
	if (p.length < 8) throw new HttpError(400, "weak_password");
	return p;
};
const requireDevice = (v: unknown) => {
	const d = str(v, 100);
	if (!d) throw new HttpError(400, "missing_device");
	return d;
};

const publicUser = (u: Pick<User, "id" | "email">) => ({ id: u.id, email: u.email });

async function createSession(userId: string) {
	const token = newToken();
	const now = Date.now();
	await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)")
		.bind(await sha256(token), userId, now + SESSION_TTL, now).run();
	return token;
}

async function sessionUser(req: Request): Promise<User & { token_hash: string }> {
	const token = req.headers.get("authorization")?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
	if (!token) throw new HttpError(401, "unauthorized");
	const row = await env.DB.prepare(
		"SELECT u.*, s.token_hash FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?",
	).bind(await sha256(token), Date.now()).first<User & { token_hash: string }>();
	if (!row) throw new HttpError(401, "unauthorized");
	return row;
}

async function register(req: Request): Promise<Response> {
	const b = await body(req);
	const email = cleanEmail(b.email);
	const password = checkPassword(b.password);
	const deviceId = requireDevice(b.deviceId);
	const id = newUserId();
	try {
		await env.DB.prepare(
			"INSERT INTO users (id, email, email_key, password_hash, device_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
		).bind(id, email, emailKey(email), await hashPassword(password), deviceId, Date.now()).run();
	} catch (e) {
		if (String(e).includes("UNIQUE")) throw new HttpError(409, "email_in_use");
		throw e;
	}
	return json({ token: await createSession(id), user: { id, email } }, 201);
}

async function login(req: Request): Promise<Response> {
	const b = await body(req);
	const email = cleanEmail(b.email);
	const password = str(b.password, 200);
	const deviceId = requireDevice(b.deviceId);
	const user: User | null = await env.DB.prepare("SELECT * FROM users WHERE email_key = ?").bind(emailKey(email)).first<User>();
	const now = Date.now();

	if (user && user.locked_until > now) throw new HttpError(429, "too_many_attempts");
	const ok = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
	if (!user || !ok) {
		if (user) {
			const failed = user.failed_logins + 1;
			await env.DB.prepare("UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?")
				.bind(failed >= MAX_FAILED ? 0 : failed, failed >= MAX_FAILED ? now + LOCK_MS : 0, user.id).run();
		}
		throw new HttpError(401, "invalid_credentials");
	}
	if (user.device_id !== deviceId) throw new HttpError(403, "device_mismatch");
	if (user.failed_logins) await env.DB.prepare("UPDATE users SET failed_logins = 0 WHERE id = ?").bind(user.id).run();
	return json({ token: await createSession(user.id), user: publicUser(user) });
}

async function changePassword(req: Request): Promise<Response> {
	const user = await sessionUser(req);
	const b = await body(req);
	if (!(await verifyPassword(str(b.currentPassword), user.password_hash))) throw new HttpError(401, "invalid_credentials");
	const next = checkPassword(b.newPassword);
	await env.DB.batch([
		env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(await hashPassword(next), user.id),
		// Cierra las demás sesiones; la actual sigue abierta.
		env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?").bind(user.id, user.token_hash),
	]);
	return json({ ok: true });
}

async function changeEmail(req: Request): Promise<Response> {
	const user = await sessionUser(req);
	const b = await body(req);
	if (!(await verifyPassword(str(b.password), user.password_hash))) throw new HttpError(401, "invalid_credentials");
	const email = cleanEmail(b.newEmail);
	try {
		await env.DB.prepare("UPDATE users SET email = ?, email_key = ? WHERE id = ?").bind(email, emailKey(email), user.id).run();
	} catch (e) {
		if (String(e).includes("UNIQUE")) throw new HttpError(409, "email_in_use");
		throw e;
	}
	return json({ user: { id: user.id, email } });
}

async function telemetry(req: Request): Promise<Response> {
	const b = await body(req);
	const clientId = str(b.client_id, 64);
	const events = Array.isArray(b.events) ? b.events : [];
	if (!clientId || events.length === 0 || events.length > 25) throw new HttpError(400, "invalid_events");
	const now = Date.now();
	const stmts = events.map((ev) => {
		const name = str(ev?.name, 40);
		const params = JSON.stringify(ev?.params ?? {});
		if (!EVENT_NAME_RE.test(name) || params.length > 2000) throw new HttpError(400, "invalid_events");
		return env.DB.prepare("INSERT INTO events (client_id, name, params, received_at) VALUES (?, ?, ?, ?)")
			.bind(clientId, name, params, now);
	});
	await env.DB.batch(stmts);
	return new Response(null, { status: 204 });
}

export default {
	async fetch(req: Request): Promise<Response> {
		const { pathname } = new URL(req.url);
		const route = `${req.method} ${pathname}`;
		try {
			switch (route) {
				case "GET /": return json({ ok: true, service: "yourbusiness-api" });
				case "POST /auth/register": return await register(req);
				case "POST /auth/login": return await login(req);
				case "POST /auth/logout": {
					const u = await sessionUser(req);
					await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(u.token_hash).run();
					return json({ ok: true });
				}
				case "GET /auth/me": return json({ user: publicUser(await sessionUser(req)) });
				case "POST /auth/password": return await changePassword(req);
				case "POST /auth/email": return await changeEmail(req);
				case "POST /telemetry": return await telemetry(req);
				default: return json({ error: "not_found" }, 404);
			}
		} catch (e) {
			if (e instanceof HttpError) return json({ error: e.code }, e.status);
			console.error(route, e);
			return json({ error: "server_error" }, 500);
		}
	},
} satisfies ExportedHandler;
