// Prueba de punta a punta del servidor de cuentas.
// Uso: node test/smoke.mjs [url]   (por defecto http://localhost:5173)
import assert from "node:assert/strict";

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
console.log(`\nTodo bien contra ${BASE}`);
