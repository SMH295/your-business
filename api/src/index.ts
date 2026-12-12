import { env } from "cloudflare:workers";
import { DUMMY_HASH, hashPassword, newResetCode, newToken, newUserId, sameText, sha256, verifyPassword } from "./crypto.ts";

const DAY = 86_400_000;
const SESSION_TTL = 180 * DAY;
const MAX_FAILED = 5;
const LOCK_MS = 15 * 60_000;
const RESET_TTL = 15 * 60_000;
const RESET_RESEND_MS = 60_000;
const RESET_MAX_TRIES = 5;
const EMAIL_RE =/^[^\s@]+@[^\s@]+\.[^\s@]+$/;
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

// Tablas y estilos en línea: es lo que Gmail y Outlook muestran bien.
const resetEmailHtml = (code: string) => `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>
<body style="margin:0;background:#f3f4f6;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1f2937">
<div style="display:none;max-height:0;overflow:hidden">Úsalo en la app para crear una contraseña nueva. Vence en 15 minutos.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#f3f4f6"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#ffffff" style="max-width:480px;border-radius:16px;border-top:4px solid #10b981">
<tr><td align="center" style="padding:32px 32px 0">
<img src="https://yourbusinesspos.com/logo-email.png" width="74" height="60" alt="YB" style="display:block;border:0">
<p style="margin:12px 0 0;font-size:20px;font-weight:700;color:#064e3b">Your <span style="color:#059669">Business</span></p>
</td></tr>
<tr><td style="padding:28px 32px 0;font-size:15px;line-height:1.6">
<h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;color:#111827">Recupera tu contraseña</h1>
<p style="margin:0">Recibimos una solicitud para cambiar la contraseña de tu cuenta de <strong>Your Business</strong>. Escribe este código en la app:</p>
</td></tr>
<tr><td style="padding:24px 32px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" bgcolor="#ecfdf5" style="padding:20px;border:1px solid #a7f3d0;border-radius:12px">
<div style="font-size:36px;font-weight:700;letter-spacing:8px;color:#065f46">${code}</div>
<div style="margin-top:6px;font-size:13px;color:#047857">Vence en 15 minutos</div>
</td></tr></table>
</td></tr>
<tr><td style="padding:0 32px 32px;font-size:14px;line-height:1.6;color:#4b5563">
<p style="margin:0 0 8px"><strong>¿No lo pediste?</strong> Ignora este correo: tu contraseña no cambia.</p>
<p style="margin:0">No compartas este código con nadie. Nunca te lo pediremos por teléfono ni por WhatsApp.</p>
</td></tr></table>
<p style="margin:20px 0 0;font-size:12px;line-height:1.6;color:#6b7280">Your Business · Punto de venta para tu negocio<br><a href="https://yourbusinesspos.com" style="color:#047857">yourbusinesspos.com</a><br>Correo automático enviado por la app Your Business. No respondas a este mensaje.</p>
</td></tr></table></body></html>`;

async function sendResetEmail(to: string, code: string): Promise<boolean> {
	const res = await fetch("https://api.resend.com/emails", {
		method: "POST",
		headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
		body: JSON.stringify({
			from: "Your Business <no-responder@yourbusinesspos.com>",
			to: [to],
			subject: `${code} es tu código de Your Business`,
			text: `Tu código de Your Business es ${code}.\n\nEscríbelo en la app para crear una contraseña nueva. Vence en 15 minutos.\n\nSi no lo pediste, ignora este correo: tu contraseña no cambia.`,
			html: resetEmailHtml(code),
		}),
	});
	if (!res.ok) console.error("resend", res.status, await res.text());
	return res.ok;
}

async function resetRequest(req: Request): Promise<Response> {
	const b = await body(req);
	const email = cleanEmail(b.email);
	const user = await env.DB.prepare("SELECT id, email FROM users WHERE email_key = ?").bind(emailKey(email)).first<Pick<User, "id" | "email">>();
	// Misma respuesta exista o no la cuenta, para no revelar qué correos están registrados.
	if (!user) return json({ ok: true });
	const now = Date.now();
	const last = await env.DB.prepare("SELECT sent_at FROM password_resets WHERE user_id = ?").bind(user.id).first<{ sent_at: number }>();
	if (last && now - last.sent_at < RESET_RESEND_MS) return json({ ok: true });

	const code = newResetCode();
	await env.DB.prepare(
		"INSERT OR REPLACE INTO password_resets (user_id, code_hash, expires_at, attempts, sent_at) VALUES (?, ?, ?, 0, ?)",
	).bind(user.id, await sha256(`${user.id}:${code}`), now + RESET_TTL, now).run();

	// Sin llave de Resend solo se permite en pruebas locales: el código vuelve en la respuesta.
	if (!env.RESEND_API_KEY) {
		if (new URL(req.url).hostname === "localhost") return json({ ok: true, testCode: code });
		throw new HttpError(503, "email_not_configured");
	}
	if (!(await sendResetEmail(user.email, code))) {
		await env.DB.prepare("DELETE FROM password_resets WHERE user_id = ?").bind(user.id).run();
		throw new HttpError(502, "email_failed");
	}
	return json({ ok: true });
}

async function resetConfirm(req: Request): Promise<Response> {
	const b = await body(req);
	const email = cleanEmail(b.email);
	const code = str(b.code, 6);
	const password = checkPassword(b.newPassword);
	// El intento se descuenta antes de comparar, en una sola consulta, para que peticiones simultáneas no pasen el límite.
	const row = await env.DB.prepare(
		"UPDATE password_resets SET attempts = attempts + 1 WHERE user_id = (SELECT id FROM users WHERE email_key = ?) AND attempts < ? AND expires_at > ? RETURNING user_id AS uid, code_hash",
	).bind(emailKey(email), RESET_MAX_TRIES, Date.now()).first<{ uid: string; code_hash: string }>();
	if (!row || !sameText(await sha256(`${row.uid}:${code}`), row.code_hash)) throw new HttpError(400, "invalid_code");
	await env.DB.batch([
		env.DB.prepare("UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = 0 WHERE id = ?")
			.bind(await hashPassword(password), row.uid),
		env.DB.prepare("DELETE FROM password_resets WHERE user_id = ?").bind(row.uid),
		env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(row.uid),
	]);
	return json({ ok: true });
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
				case "POST /auth/reset/request": return await resetRequest(req);
				case "POST /auth/reset/confirm": return await resetConfirm(req);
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
