// Prueba de punta a punta del servidor de cuentas.
// Uso: node test/smoke.mjs [url]   (por defecto http://localhost:5173)
import assert from "node:assert/strict";
import { createPrivateKey, sign } from "node:crypto";

const BASE = process.argv[2] ?? "http://localhost:5173";
const email = `prueba-${Date.now()}@example.com`;
const device = "device-A";

async function call(method, path, body, token) {
	const res = await fetch(BASE + path, {
		method,
		headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
		body: body && JSON.stringify(body),
	});
	const text = await res.text();
	try {
		return { status: res.status, data: text ? JSON.parse(text) : null };
	} catch {
		throw new Error(`${method} ${path} devolvió ${res.status} sin JSON: ${text.slice(0, 120)}`);
	}
}

const step = async (name, fn) => { await fn(); console.log("ok -", name); };

let token;
await step("registro", async () => {
	const r = await call("POST", "/auth/register", { email, password: "clave-segura-1", deviceId: device });
	assert.equal(r.status, 201);
	assert.match(r.data.token, /^[0-9a-f]{64}$/);
	token = r.data.token;
});
await step("correo repetido", async () => {
	const r = await call("POST", "/auth/register", { email, password: "otra-clave-1", deviceId: device });
	assert.deepEqual([r.status, r.data.error], [409, "email_in_use"]);
});
const gmail = `prueba${Date.now()}@gmail.com`;
await step("variantes de Gmail cuentan como el mismo correo", async () => {
	assert.equal((await call("POST", "/auth/register", { email: gmail, password: "clave-segura-1", deviceId: device })).status, 201);
	const [user, domain] = gmail.split("@");
	for (const variant of [`${user.slice(0, 3)}.${user.slice(3)}@${domain}`, `${user}+tienda@${domain}`, `${user}@googlemail.com`]) {
		const r = await call("POST", "/auth/register", { email: variant, password: "clave-segura-1", deviceId: device });
		assert.deepEqual([r.status, r.data.error], [409, "email_in_use"], variant);
	}
	const login = await call("POST", "/auth/login", { email: `${user.slice(0, 3)}.${user.slice(3)}@${domain}`, password: "clave-segura-1", deviceId: device });
	assert.equal(login.status, 200);
});
await step("contraseña corta", async () => {
	const r = await call("POST", "/auth/register", { email: "x" + email, password: "123", deviceId: device });
	assert.deepEqual([r.status, r.data.error], [400, "weak_password"]);
});
await step("me con token", async () => {
	const r = await call("GET", "/auth/me", null, token);
	assert.deepEqual([r.status, r.data.user.email], [200, email]);
});
await step("me sin token", async () => {
	assert.equal((await call("GET", "/auth/me")).status, 401);
});
await step("login correcto (correo en mayúsculas)", async () => {
	const r = await call("POST", "/auth/login", { email: email.toUpperCase(), password: "clave-segura-1", deviceId: device });
	assert.equal(r.status, 200);
});
await step("login desde otro computador", async () => {
	const r = await call("POST", "/auth/login", { email, password: "clave-segura-1", deviceId: "device-B" });
	assert.deepEqual([r.status, r.data.error], [403, "device_mismatch"]);
});
await step("login con contraseña mala", async () => {
	const r = await call("POST", "/auth/login", { email, password: "mala", deviceId: device });
	assert.deepEqual([r.status, r.data.error], [401, "invalid_credentials"]);
});
await step("correo inexistente da el mismo error", async () => {
	const r = await call("POST", "/auth/login", { email: "nadie@example.com", password: "x", deviceId: device });
	assert.deepEqual([r.status, r.data.error], [401, "invalid_credentials"]);
});
await step("cambiar contraseña", async () => {
	assert.equal((await call("POST", "/auth/password", { currentPassword: "mala", newPassword: "nueva-clave-2" }, token)).status, 401);
	assert.equal((await call("POST", "/auth/password", { currentPassword: "clave-segura-1", newPassword: "nueva-clave-2" }, token)).status, 200);
	assert.equal((await call("POST", "/auth/login", { email, password: "nueva-clave-2", deviceId: device })).status, 200);
});
const email2 = "nuevo-" + email;
await step("cambiar correo", async () => {
	const r = await call("POST", "/auth/email", { password: "nueva-clave-2", newEmail: email2 }, token);
	assert.deepEqual([r.status, r.data.user.email], [200, email2]);
});
await step("bloqueo tras 5 intentos fallidos", async () => {
	for (let i = 0; i < 5; i++) await call("POST", "/auth/login", { email: email2, password: "mala", deviceId: device });
	const r = await call("POST", "/auth/login", { email: email2, password: "nueva-clave-2", deviceId: device });
	assert.deepEqual([r.status, r.data.error], [429, "too_many_attempts"]);
});
await step("recuperar contraseña con código", async () => {
	const unknown = await call("POST", "/auth/reset/request", { email: "nadie-" + email });
	assert.deepEqual([unknown.status, unknown.data.testCode], [200, undefined]); // no revela si existe
	const r = await call("POST", "/auth/reset/request", { email: email2 });
	assert.equal(r.status, 200);
	if (!r.data.testCode) return console.log("   (sin código de prueba: se envió correo real, se omite el resto)");
	const again = await call("POST", "/auth/reset/request", { email: email2 });
	assert.equal(again.data.testCode, undefined); // no reenvía antes de 1 minuto
	const wrong = String((Number(r.data.testCode) + 1) % 1_000_000).padStart(6, "0");
	assert.deepEqual((await call("POST", "/auth/reset/confirm", { email: email2, code: wrong, newPassword: "recuperada-3" })).data.error, "invalid_code");
	assert.equal((await call("POST", "/auth/reset/confirm", { email: email2, code: r.data.testCode, newPassword: "recuperada-3" })).status, 200);
	assert.equal((await call("GET", "/auth/me", null, token)).status, 401); // cerró las sesiones viejas
	assert.equal((await call("POST", "/auth/reset/confirm", { email: email2, code: r.data.testCode, newPassword: "otra-4444" })).status, 400); // un solo uso
	const login = await call("POST", "/auth/login", { email: email2, password: "recuperada-3", deviceId: device }); // y desbloquea la cuenta
	assert.equal(login.status, 200);
	token = login.data.token;
});
await step("el código se bloquea tras 5 intentos, aunque lleguen a la vez", async () => {
	const mail = `limite${Date.now()}@example.com`;
	await call("POST", "/auth/register", { email: mail, password: "clave-segura-1", deviceId: device });
	const { testCode } = (await call("POST", "/auth/reset/request", { email: mail })).data;
	if (!testCode) return;
	const confirm = (code) => call("POST", "/auth/reset/confirm", { email: mail, code, newPassword: "recuperada-3" });
	const wrong = String((Number(testCode) + 1) % 1_000_000).padStart(6, "0");
	await Promise.all(Array.from({ length: 5 }, () => confirm(wrong)));
	assert.equal((await confirm(testCode)).status, 400);
});
await step("cerrar sesión", async () => {
	assert.equal((await call("POST", "/auth/logout", null, token)).status, 200);
	assert.equal((await call("GET", "/auth/me", null, token)).status, 401);
});
await step("telemetría", async () => {
	const ok = await call("POST", "/telemetry", { client_id: "test-client", events: [{ name: "app_opened", params: { v: "1.2.4" } }] });
	assert.equal(ok.status, 204);
	const bad = await call("POST", "/telemetry", { client_id: "test-client", events: [{ name: "Bad Name!" }] });
	assert.equal(bad.status, 400);
});

// ─── Cajas (plan Negocios) ───────────────────────────────────────────────────
// Licencias firmadas con la llave de PRUEBA: el servidor solo la acepta en localhost.
const TEST_SEED = "uRbWhsDf3B+vcjHW6PEBYaru7vcVqKXebb2nGWP4Gzo=";
const testKey = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(TEST_SEED, "base64")]), format: "der", type: "pkcs8" });
const license = (payload) => {
	const p = Buffer.from(JSON.stringify(payload));
	return `YB1-${p.toString("base64url")}.${sign(null, p, testKey).toString("base64url")}`;
};
const shop = `negocio${Date.now()}@example.com`;
const pass = "clave-segura-1";
let admin, caja2;
await step("cuenta Gratis/Pro: el segundo computador sigue bloqueado", async () => {
	admin = (await call("POST", "/auth/register", { email: shop, password: pass, deviceId: "caja-A" })).data.token;
	const pro = await call("POST", "/license", { key: license({ email: shop, tier: "pro", expires_at: null }) }, admin);
	assert.deepEqual([pro.status, pro.data.multi], [200, false]);
	const r = await call("POST", "/auth/login", { email: shop, password: pass, deviceId: "caja-B" });
	assert.deepEqual([r.status, r.data.error], [403, "device_mismatch"]);
	assert.equal((await call("GET", "/devices", null, admin)).data.error, "plan_required");
});
await step("licencia falsa o de otro correo se rechaza", async () => {
	const fake = license({ email: shop, tier: "negocios" }).replace(/.$/, (c) => (c === "A" ? "B" : "A"));
	assert.equal((await call("POST", "/license", { key: fake }, admin)).data.error, "invalid_license");
	assert.equal((await call("POST", "/license", { key: license({ email: "otro@example.com", tier: "negocios" }) }, admin)).data.error, "email_mismatch");
	assert.equal((await call("POST", "/license", { key: license({ email: shop, tier: "negocios", expires_at: "2020-01-01T00:00:00Z" }) }, admin)).data.error, "license_expired");
});
await step("Negocios: caja nueva queda en espera hasta que el admin la apruebe", async () => {
	const key = license({ email: shop, tier: "negocios", expires_at: null });
	assert.equal((await call("POST", "/license", { key }, admin)).data.multi, true);
	const login = () => call("POST", "/auth/login", { email: shop, password: pass, deviceId: "caja-B" });
	assert.equal((await login()).data.error, "device_pending");
	assert.equal((await login()).data.error, "device_pending");
	const list = (await call("GET", "/devices", null, admin)).data.devices;
	assert.deepEqual(list.map((d) => [d.id, d.status, d.is_admin]), [["caja-A", "active", true], ["caja-B", "pending", false]]);
	assert.equal((await call("POST", "/devices/approve", { id: "caja-B", name: "Sucursal Norte" }, admin)).status, 200);
	const r = await login();
	assert.deepEqual([r.status, r.data.device], [200, { name: "Sucursal Norte", is_admin: false }]);
	caja2 = r.data.token;
	const lic = (await call("GET", "/license", null, caja2)).data;
	assert.deepEqual([lic.key, lic.multi], [key, true]); // la caja recibe la clave sin pegarla
});
await step("una caja no puede hacer cosas de administrador", async () => {
	assert.equal((await call("GET", "/devices", null, caja2)).data.error, "admin_only");
	assert.equal((await call("POST", "/devices/approve", { id: "caja-A" }, caja2)).data.error, "admin_only");
	assert.equal((await call("POST", "/products", { action: "create", nombre: "X", precio: 1 }, caja2)).data.error, "admin_only");
	assert.equal((await call("GET", "/admin/board", null, caja2)).data.error, "admin_only");
	assert.equal((await call("POST", "/devices/remove", { id: "caja-A" }, admin)).data.error, "cannot_remove_admin");
});
await step("catálogo: semilla una sola vez y solo el admin lo cambia", async () => {
	let r = await call("POST", "/products", { action: "seed", products: [{ nombre: "Café", precio: 3000 }, { nombre: "Pan", precio: 1500 }] }, admin);
	assert.equal(r.data.products.length, 2);
	r = await call("POST", "/products", { action: "seed", products: [{ nombre: "Otro", precio: 1 }] }, admin);
	assert.equal(r.data.products.length, 2);
	const pan = r.data.products.find((p) => p.nombre === "Pan");
	await call("POST", "/products", { action: "update", id: pan.id, nombre: "Pan", precio: 1800 }, admin);
	const seen = (await call("GET", "/products", null, caja2)).data.products;
	assert.equal(seen.find((p) => p.nombre === "Pan").precio, 1800);
	assert.equal((await call("POST", "/products", { action: "create", nombre: "", precio: 5 }, admin)).data.error, "invalid_product");
});
await step("sincronizar ventas sin duplicar y verlas en el panel", async () => {
	const now = new Date().toISOString().replace("T", " ").slice(0, 19);
	const sale = { local_id: 1, numero_orden: 1, fecha_hora: now, total: 4800, detalle: "[]" };
	const order = { local_id: 1, numero_orden: 1, total: 4800, detalle: "[]", nota: "sin azúcar", hecho: false, creado_en: now };
	assert.equal((await call("POST", "/sync/push", { sales: [sale], orders: [order] }, caja2)).status, 200);
	assert.equal((await call("POST", "/sync/push", { sales: [sale] }, caja2)).status, 200); // reenvío
	await call("POST", "/sync/push", { sales: [{ ...sale, total: 3000 }] }, admin); // mismo número, otra caja
	const from = new Date(Date.now() - 3600e3).toISOString().replace("T", " ").slice(0, 19);
	const to = new Date(Date.now() + 3600e3).toISOString().replace("T", " ").slice(0, 19);
	const sum = (await call("GET", `/admin/summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, null, admin)).data;
	assert.deepEqual(sum.byDevice.map((d) => [d.device_id, d.count, d.total]).sort(), [["caja-A", 1, 3000], ["caja-B", 1, 4800]]);
	assert.equal((await call("GET", "/admin/board", null, admin)).data.orders[0].nota, "sin azúcar");
	await call("POST", "/sync/push", { orders: [{ ...order, hecho: true }], deletedSales: [1] }, caja2);
	assert.equal((await call("GET", "/admin/board", null, admin)).data.orders.length, 0);
	const after = (await call("GET", `/admin/summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, null, admin)).data;
	assert.equal(after.sales.length, 1);
	assert.equal((await call("POST", "/sync/push", { sales: [{ ...sale, fecha_hora: "ayer" }] }, caja2)).status, 400);
});
await step("quitar una caja cierra su sesión", async () => {
	assert.equal((await call("POST", "/devices/remove", { id: "caja-B" }, admin)).status, 200);
	assert.equal((await call("GET", "/auth/me", null, caja2)).status, 401);
	const r = await call("POST", "/auth/login", { email: shop, password: pass, deviceId: "caja-B" });
	assert.equal(r.data.error, "device_removed");
});
console.log(`\nTodo bien contra ${BASE}`);
