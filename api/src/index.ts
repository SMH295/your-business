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

type User = {
	id: string; email: string; password_hash: string; device_id: string; failed_logins: number; locked_until: number;
	license_key: string | null; tier: string; tier_expires: number | null;
};
type Device = { id: string; name: string; status: "pending" | "active" | "removed"; is_admin: number; created_at: number; last_seen: number };
// Fila de sesión: la cuenta más la caja que la abrió (NULL en sesiones de antes de las cajas).
type SessionUser = User & { token_hash: string; session_device: string | null; device_name: string | null; device_status: string | null; is_admin: number | null };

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

async function createSession(userId: string, deviceId: string) {
	const token = newToken();
	const now = Date.now();
	await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, device_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)")
		.bind(await sha256(token), userId, deviceId, now + SESSION_TTL, now).run();
	return token;
}

// Negocios (o Empresarial) vigente: varias cajas y panel de administrador.
const MULTI_TIERS = ["negocios", "empresarial"];
const LICENSE_GRACE = 7 * DAY;
const hasMultiCaja = (u: Pick<User, "tier" | "tier_expires">) =>
	MULTI_TIERS.includes(u.tier) && (u.tier_expires == null || Date.now() < u.tier_expires + LICENSE_GRACE);

async function sessionUser(req: Request): Promise<SessionUser> {
	const token = req.headers.get("authorization")?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
	if (!token) throw new HttpError(401, "unauthorized");
	const row = await env.DB.prepare(
		`SELECT u.*, s.token_hash, s.device_id AS session_device, d.name AS device_name, d.status AS device_status, d.is_admin
		 FROM sessions s JOIN users u ON u.id = s.user_id
		 LEFT JOIN devices d ON d.user_id = s.user_id AND d.id = s.device_id
		 WHERE s.token_hash = ? AND s.expires_at > ?`,
	).bind(await sha256(token), Date.now()).first<SessionUser>();
	if (!row) throw new HttpError(401, "unauthorized");
	if (row.session_device) {
		if (row.device_status !== "active") throw new HttpError(403, "device_removed");
		// Si el plan Negocios vence, las cajas extra dejan de funcionar; la administradora sigue.
		if (!row.is_admin && !hasMultiCaja(row)) throw new HttpError(403, "plan_required");
	}
	return row;
}

const publicDevice = (u: SessionUser) => ({ name: u.device_name ?? "Caja principal", is_admin: u.session_device ? !!u.is_admin : true });

async function register(req: Request): Promise<Response> {
	const b = await body(req);
	const email = cleanEmail(b.email);
	const password = checkPassword(b.password);
	const deviceId = requireDevice(b.deviceId);
	const id = newUserId();
	const now = Date.now();
	try {
		await env.DB.batch([
			env.DB.prepare("INSERT INTO users (id, email, email_key, password_hash, device_id, created_at) VALUES (?, ?, ?, ?, ?, ?)")
				.bind(id, email, emailKey(email), await hashPassword(password), deviceId, now),
			env.DB.prepare("INSERT INTO devices (user_id, id, name, status, is_admin, created_at, last_seen) VALUES (?, ?, 'Caja principal', 'active', 1, ?, ?)")
				.bind(id, deviceId, now, now),
		]);
	} catch (e) {
		if (String(e).includes("UNIQUE")) throw new HttpError(409, "email_in_use");
		throw e;
	}
	return json({ token: await createSession(id, deviceId), user: { id, email }, device: { name: "Caja principal", is_admin: true } }, 201);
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
	if (user.failed_logins) await env.DB.prepare("UPDATE users SET failed_logins = 0 WHERE id = ?").bind(user.id).run();

	const device = await env.DB.prepare("SELECT * FROM devices WHERE user_id = ? AND id = ?").bind(user.id, deviceId).first<Device>();
	if (!device) {
		if (!hasMultiCaja(user)) throw new HttpError(403, "device_mismatch");
		// Computador nuevo en una cuenta Negocios: queda en espera hasta que la caja administradora lo apruebe.
		const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM devices WHERE user_id = ?").bind(user.id).first<{ n: number }>())!.n;
		await env.DB.prepare("INSERT INTO devices (user_id, id, name, status, is_admin, created_at, last_seen) VALUES (?, ?, ?, 'pending', 0, ?, ?)")
			.bind(user.id, deviceId, `Caja ${n + 1}`, now, now).run();
		throw new HttpError(403, "device_pending");
	}
	if (device.status === "pending") throw new HttpError(403, "device_pending");
	if (device.status === "removed") throw new HttpError(403, "device_removed");
	if (!device.is_admin && !hasMultiCaja(user)) throw new HttpError(403, "plan_required");
	return json({ token: await createSession(user.id, deviceId), user: publicUser(user), device: { name: device.name, is_admin: !!device.is_admin } });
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

// ─── Licencias ────────────────────────────────────────────────────────────────
// Misma llave pública con la que la app verifica las claves YB1-.
const LICENSE_PUBLIC_KEY = "salFzThZYuhzlElqLbiaLx8Eqhq0lNzuly1rV9SbJWg=";
// Solo para las pruebas locales (test/smoke.mjs firma con su pareja); nunca vale fuera de localhost.
const TEST_LICENSE_PUBLIC_KEY = "AQrnCfFLpfUdY9muPhjyic9UVWJvn3pzPzho0BjLioI=";
const TIERS = ["pro", "negocios", "empresarial"];

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64url = (s: string) => b64(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));

async function verifyLicense(key: string, email: string, local: boolean): Promise<{ tier: string; expires: number | null }> {
	const m = key.match(/^YB1-([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/);
	if (!m) throw new HttpError(400, "invalid_license");
	const payload = b64url(m[1]);
	const sig = b64url(m[2]);
	let ok = false;
	for (const pub of local ? [LICENSE_PUBLIC_KEY, TEST_LICENSE_PUBLIC_KEY] : [LICENSE_PUBLIC_KEY]) {
		const k = await crypto.subtle.importKey("raw", b64(pub), { name: "Ed25519" }, false, ["verify"]);
		if (await crypto.subtle.verify("Ed25519", k, sig, payload)) { ok = true; break; }
	}
	if (!ok) throw new HttpError(400, "invalid_license");
	let p: { email?: string; tier?: string; expires_at?: string | null };
	try { p = JSON.parse(new TextDecoder().decode(payload)); } catch { throw new HttpError(400, "invalid_license"); }
	if (typeof p.email !== "string" || p.email.trim().toLowerCase() !== email.toLowerCase()) throw new HttpError(400, "email_mismatch");
	if (!TIERS.includes(p.tier ?? "")) throw new HttpError(400, "invalid_license");
	const expires = p.expires_at ? Date.parse(p.expires_at) : null;
	if (expires !== null && (Number.isNaN(expires) || Date.now() > expires + LICENSE_GRACE)) throw new HttpError(400, "license_expired");
	return { tier: p.tier!, expires };
}

async function registerLicense(req: Request): Promise<Response> {
	const user = await sessionUser(req);
	const key = str((await body(req)).key, 2000);
	const { tier, expires } = await verifyLicense(key, user.email, new URL(req.url).hostname === "localhost");
	await env.DB.prepare("UPDATE users SET license_key = ?, tier = ?, tier_expires = ? WHERE id = ?").bind(key, tier, expires, user.id).run();
	return json({ tier, multi: hasMultiCaja({ tier, tier_expires: expires }) });
}

// ─── Cajas ────────────────────────────────────────────────────────────────────
async function multiUser(req: Request) {
	const u = await sessionUser(req);
	if (!hasMultiCaja(u)) throw new HttpError(403, "plan_required");
	return u;
}
async function adminUser(req: Request) {
	const u = await multiUser(req);
	// Sesiones de antes de las cajas no tienen caja: eran del único computador, el administrador.
	if (u.session_device && !u.is_admin) throw new HttpError(403, "admin_only");
	return u;
}
const deviceOf = (u: SessionUser) => u.session_device ?? u.device_id;
const cajaName = (v: unknown) => {
	const n = str(v, 40).trim();
	if (!n) throw new HttpError(400, "invalid_name");
	return n;
};

async function listDevices(req: Request): Promise<Response> {
	const u = await adminUser(req);
	const { results } = await env.DB.prepare(
		"SELECT id, name, status, is_admin, created_at, last_seen FROM devices WHERE user_id = ? AND status != 'removed' ORDER BY is_admin DESC, created_at",
	).bind(u.id).all<Device>();
	return json({ devices: results.map((d) => ({ ...d, is_admin: !!d.is_admin, current: d.id === deviceOf(u) })) });
}

async function changeDevice(req: Request, action: "approve" | "rename" | "remove"): Promise<Response> {
	const u = await adminUser(req);
	const b = await body(req);
	const id = str(b.id, 100);
	const d = await env.DB.prepare("SELECT * FROM devices WHERE user_id = ? AND id = ?").bind(u.id, id).first<Device>();
	if (!d || d.status === "removed") throw new HttpError(404, "device_not_found");
	if (action === "approve") {
		if (d.status !== "pending") throw new HttpError(409, "not_pending");
		await env.DB.prepare("UPDATE devices SET status = 'active', name = ? WHERE user_id = ? AND id = ?").bind(cajaName(b.name ?? d.name), u.id, id).run();
	} else if (action === "rename") {
		await env.DB.prepare("UPDATE devices SET name = ? WHERE user_id = ? AND id = ?").bind(cajaName(b.name), u.id, id).run();
	} else {
		if (d.is_admin) throw new HttpError(409, "cannot_remove_admin");
		await env.DB.batch([
			env.DB.prepare("UPDATE devices SET status = 'removed' WHERE user_id = ? AND id = ?").bind(u.id, id),
			env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND device_id = ?").bind(u.id, id),
		]);
	}
	return json({ ok: true });
}

// ─── Sincronización (caja → nube) ────────────────────────────────────────────
const SQL_TIME_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const MAX_BATCH = 100;
const num = (v: unknown, max = 1e10) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max ? v : null);
const time = (v: unknown) => {
	const t = str(v, 19);
	if (!SQL_TIME_RE.test(t)) throw new HttpError(400, "invalid_sync");
	return t;
};
const ids = (v: unknown) => {
	const a = Array.isArray(v) ? v : [];
	if (a.length > MAX_BATCH || a.some((x) => !Number.isInteger(x))) throw new HttpError(400, "invalid_sync");
	return a as number[];
};

async function syncPush(req: Request): Promise<Response> {
	const u = await multiUser(req);
	const dev = deviceOf(u);
	const b = await body(req);
	const sales = Array.isArray(b.sales) ? b.sales : [];
	const orders = Array.isArray(b.orders) ? b.orders : [];
	const delSales = ids(b.deletedSales);
	const delOrders = ids(b.deletedOrders);
	if (sales.length > MAX_BATCH || orders.length > MAX_BATCH) throw new HttpError(400, "invalid_sync");

	const stmts = [env.DB.prepare("UPDATE devices SET last_seen = ? WHERE user_id = ? AND id = ?").bind(Date.now(), u.id, dev)];
	for (const v of sales) {
		const id = v?.local_id, n = num(v?.numero_orden, 1e7), total = num(v?.total), detalle = str(v?.detalle, 20000);
		if (!Number.isInteger(id) || n === null || total === null || !detalle) throw new HttpError(400, "invalid_sync");
		stmts.push(env.DB.prepare(
			"INSERT OR IGNORE INTO cloud_sales (user_id, device_id, local_id, numero_orden, fecha_hora, total, detalle) VALUES (?, ?, ?, ?, ?, ?, ?)",
		).bind(u.id, dev, id, n, time(v.fecha_hora), total, detalle));
	}
	for (const o of orders) {
		const id = o?.local_id;
		if (!Number.isInteger(id)) throw new HttpError(400, "invalid_sync");
		stmts.push(env.DB.prepare(
			"INSERT INTO cloud_orders (user_id, device_id, local_id, numero_orden, total, detalle, nota, hecho, creado_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) " +
			"ON CONFLICT (user_id, device_id, local_id) DO UPDATE SET nota = excluded.nota, hecho = excluded.hecho",
		).bind(u.id, dev, id, num(o.numero_orden, 1e7), num(o.total), str(o.detalle, 20000) || null, str(o.nota, 1000), o.hecho ? 1 : 0, time(o.creado_en)));
	}
	for (const id of delSales) stmts.push(env.DB.prepare("DELETE FROM cloud_sales WHERE user_id = ? AND device_id = ? AND local_id = ?").bind(u.id, dev, id));
	for (const id of delOrders) stmts.push(env.DB.prepare("DELETE FROM cloud_orders WHERE user_id = ? AND device_id = ? AND local_id = ?").bind(u.id, dev, id));
	await env.DB.batch(stmts);
	return json({ ok: true });
}

// ─── Catálogo del negocio ─────────────────────────────────────────────────────
const IMAGE_ID_RE = /^[0-9a-f]{64}$/;
const productFields = (b: Record<string, unknown>) => {
	const nombre = str(b.nombre, 100).trim();
	const precio = num(b.precio, 1e9);
	// Opcionales. null = vacío; si no vienen (apps anteriores a la 1.3.0) se conserva lo que había.
	const costo = b.costo == null ? null : num(b.costo, 1e9);
	const imagen = b.imagen == null ? null : str(b.imagen, 64);
	if (!nombre || !precio || (b.costo != null && costo === null) || (imagen !== null && !IMAGE_ID_RE.test(imagen))) throw new HttpError(400, "invalid_product");
	return { nombre, precio, costo, categoria: str(b.categoria, 40).trim(), imagen };
};
// El costo es información del dueño: solo lo recibe la caja administradora.
const isAdminBox = (u: SessionUser) => !u.session_device || !!u.is_admin;
const listProducts = async (userId: string, admin: boolean) =>
	(await env.DB.prepare(`SELECT id, nombre, precio, categoria, imagen${admin ? ", costo" : ""} FROM cloud_products WHERE user_id = ? AND deleted = 0 ORDER BY nombre`).bind(userId).all()).results;

async function getProducts(req: Request): Promise<Response> {
	const u = await multiUser(req);
	// Las cajas lo piden cada pocos minutos: sirve también de "última conexión".
	await env.DB.prepare("UPDATE devices SET last_seen = ? WHERE user_id = ? AND id = ?").bind(Date.now(), u.id, deviceOf(u)).run();
	return json({ products: await listProducts(u.id, isAdminBox(u)) });
}

const INSERT_PRODUCT = "INSERT INTO cloud_products (user_id, nombre, precio, costo, categoria, imagen, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)";
async function changeProducts(req: Request): Promise<Response> {
	const u = await adminUser(req);
	const b = await body(req);
	const now = Date.now();
	if (b.action === "seed") {
		// Primera vez: el catálogo de la caja administradora pasa a ser el del negocio (solo si la nube está vacía).
		const items = Array.isArray(b.products) ? b.products : [];
		if (items.length > 1000) throw new HttpError(400, "invalid_product");
		const has = await env.DB.prepare("SELECT 1 FROM cloud_products WHERE user_id = ? LIMIT 1").bind(u.id).first();
		if (!has && items.length) {
			const stmts = items.map((p) => {
				const f = productFields(p ?? {});
				return env.DB.prepare(INSERT_PRODUCT).bind(u.id, f.nombre, f.precio, f.costo, f.categoria, f.imagen, now);
			});
			for (let i = 0; i < stmts.length; i += MAX_BATCH) await env.DB.batch(stmts.slice(i, i + MAX_BATCH));
		}
	} else if (b.action === "create") {
		const f = productFields(b);
		await env.DB.prepare(INSERT_PRODUCT).bind(u.id, f.nombre, f.precio, f.costo, f.categoria, f.imagen, now).run();
	} else if (b.action === "update") {
		const f = productFields(b);
		const set = ["nombre = ?", "precio = ?", "updated_at = ?"], args: (string | number | null)[] = [f.nombre, f.precio, now];
		for (const k of ["costo", "categoria", "imagen"] as const) if (b[k] !== undefined) { set.push(`${k} = ?`); args.push(f[k]); }
		const r = await env.DB.prepare(`UPDATE cloud_products SET ${set.join(", ")} WHERE id = ? AND user_id = ? AND deleted = 0`)
			.bind(...args, Number(b.id), u.id).run();
		if (!r.meta.changes) throw new HttpError(404, "product_not_found");
	} else if (b.action === "delete") {
		const r = await env.DB.prepare("UPDATE cloud_products SET deleted = 1, updated_at = ? WHERE id = ? AND user_id = ? AND deleted = 0")
			.bind(now, Number(b.id), u.id).run();
		if (!r.meta.changes) throw new HttpError(404, "product_not_found");
	} else throw new HttpError(400, "invalid_product");
	// Imágenes que ya no usa ningún producto.
	if (b.action === "update" || b.action === "delete")
		await env.DB.prepare("DELETE FROM cloud_images WHERE user_id = ?1 AND id NOT IN (SELECT imagen FROM cloud_products WHERE user_id = ?1 AND deleted = 0 AND imagen IS NOT NULL)").bind(u.id).run();
	return json({ products: await listProducts(u.id, true) });
}

// ─── Imágenes de productos ────────────────────────────────────────────────────
const IMAGE_RE = /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/;
const MAX_IMAGE = 82_000; // 60 KB en base64
const MAX_IMAGES = 2000;

async function getImage(req: Request): Promise<Response> {
	const u = await multiUser(req);
	const img = await env.DB.prepare("SELECT data FROM cloud_images WHERE user_id = ? AND id = ?").bind(u.id, new URL(req.url).searchParams.get("id") ?? "").first<{ data: string }>();
	if (!img) throw new HttpError(404, "image_not_found");
	return json(img);
}

async function putImage(req: Request): Promise<Response> {
	const u = await adminUser(req);
	const data = str((await body(req)).data, MAX_IMAGE);
	if (!IMAGE_RE.test(data)) throw new HttpError(400, "invalid_image");
	const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM cloud_images WHERE user_id = ?").bind(u.id).first<{ n: number }>();
	if (count!.n >= MAX_IMAGES) throw new HttpError(409, "too_many_images");
	const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data)));
	const id = [...hash].map((x) => x.toString(16).padStart(2, "0")).join("");
	await env.DB.prepare("INSERT OR IGNORE INTO cloud_images (user_id, id, data) VALUES (?, ?, ?)").bind(u.id, id, data).run();
	return json({ id });
}

// ─── Panel del administrador ──────────────────────────────────────────────────
async function adminSummary(req: Request): Promise<Response> {
	const u = await adminUser(req);
	const q = new URL(req.url).searchParams;
	const from = time(q.get("from")), to = time(q.get("to")); // límites del día local, ya pasados a UTC por la app
	const [byDevice, sales] = await env.DB.batch([
		env.DB.prepare(
			"SELECT device_id, COUNT(*) AS count, COALESCE(SUM(total), 0) AS total FROM cloud_sales WHERE user_id = ? AND fecha_hora >= ? AND fecha_hora < ? GROUP BY device_id",
		).bind(u.id, from, to),
		env.DB.prepare(
			"SELECT device_id, numero_orden, fecha_hora, total, detalle FROM cloud_sales WHERE user_id = ? AND fecha_hora >= ? AND fecha_hora < ? ORDER BY fecha_hora DESC LIMIT 200",
		).bind(u.id, from, to),
	]);
	return json({ byDevice: byDevice.results, sales: sales.results });
}

// Todas las ventas desde una fecha, por páginas (pestaña Inteligencia). "next" es el cursor de la siguiente.
const SALES_PAGE = 1000;
async function adminSales(req: Request): Promise<Response> {
	const u = await adminUser(req);
	const q = new URL(req.url).searchParams;
	const [at, dev, id] = q.get("after") ? [time(q.get("after")!.slice(0, 19)), str(q.get("dev"), 100), Number(q.get("id"))] : [time(q.get("from")), "", -1];
	if (!Number.isInteger(id)) throw new HttpError(400, "invalid_sync");
	const { results } = await env.DB.prepare(
		"SELECT device_id, local_id, fecha_hora, total, detalle FROM cloud_sales WHERE user_id = ? AND fecha_hora >= ? AND (fecha_hora, device_id, local_id) > (?, ?, ?) ORDER BY fecha_hora, device_id, local_id LIMIT ?",
	).bind(u.id, at, at, dev, id, SALES_PAGE).all<{ device_id: string; local_id: number; fecha_hora: string }>();
	const last = results.length === SALES_PAGE ? results[results.length - 1] : null;
	return json({ sales: results, next: last && { after: last.fecha_hora, dev: last.device_id, id: last.local_id } });
}

async function adminBoard(req: Request): Promise<Response> {
	const u = await adminUser(req);
	const since = new Date(Date.now() - DAY).toISOString().replace("T", " ").slice(0, 19);
	const { results } = await env.DB.prepare(
		"SELECT device_id, local_id, numero_orden, total, detalle, nota, hecho, creado_en FROM cloud_orders WHERE user_id = ? AND creado_en >= ? AND hecho = 0 ORDER BY creado_en LIMIT 300",
	).bind(u.id, since).all();
	return json({ orders: results });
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
				case "GET /auth/me": {
					const u = await sessionUser(req);
					return json({ user: publicUser(u), device: publicDevice(u) });
				}
				case "POST /auth/password": return await changePassword(req);
				case "POST /auth/email": return await changeEmail(req);
				case "POST /auth/reset/request": return await resetRequest(req);
				case "POST /auth/reset/confirm": return await resetConfirm(req);
				case "POST /telemetry": return await telemetry(req);
				case "POST /license": return await registerLicense(req);
				case "GET /license": {
					const u = await sessionUser(req);
					return json({ key: u.license_key, tier: u.tier, multi: hasMultiCaja(u), device: publicDevice(u) });
				}
				case "GET /devices": return await listDevices(req);
				case "POST /devices/approve": return await changeDevice(req, "approve");
				case "POST /devices/rename": return await changeDevice(req, "rename");
				case "POST /devices/remove": return await changeDevice(req, "remove");
				case "POST /sync/push": return await syncPush(req);
				case "GET /products": return await getProducts(req);
				case "POST /products": return await changeProducts(req);
				case "GET /admin/summary": return await adminSummary(req);
				case "GET /products/image": return await getImage(req);
				case "POST /products/image": return await putImage(req);
				case "GET /admin/sales": return await adminSales(req);
				case "GET /admin/board": return await adminBoard(req);
				default: return json({ error: "not_found" }, 404);
			}
		} catch (e) {
			if (e instanceof HttpError) return json({ error: e.code }, e.status);
			console.error(route, e);
			return json({ error: "server_error" }, 500);
		}
	},
} satisfies ExportedHandler;
