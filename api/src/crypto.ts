// Contraseñas: PBKDF2-SHA256. 100.000 iteraciones es el máximo que permite Workers.
const ITERATIONS = 100_000;
const enc = new TextEncoder();

const toHex = (buf: ArrayBuffer | Uint8Array) =>
	[...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (hex: string) =>
	new Uint8Array(hex.match(/../g)!.map((h) => parseInt(h, 16)));

async function derive(password: string, salt: Uint8Array, iterations: number) {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	return crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
}

/** Devuelve "pbkdf2$<iteraciones>$<sal hex>$<hash hex>". */
export async function hashPassword(password: string): Promise<string> {
	const salt = crypto.getRandomValues(new Uint8Array(16));
	return `pbkdf2$${ITERATIONS}$${toHex(salt)}$${toHex(await derive(password, salt, ITERATIONS))}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
	const [scheme, iter, saltHex, hashHex] = stored.split("$");
	if (scheme !== "pbkdf2" || !saltHex || !hashHex) return false;
	const actual = new Uint8Array(await derive(password, fromHex(saltHex), Number(iter)));
	const expected = fromHex(hashHex);
	return actual.length === expected.length && crypto.subtle.timingSafeEqual(actual, expected);
}

// Hash con el que se compara cuando el correo no existe, para que la respuesta tarde lo mismo.
export const DUMMY_HASH = `pbkdf2$${ITERATIONS}$${"00".repeat(16)}$${"00".repeat(32)}`;

export const newToken = () => toHex(crypto.getRandomValues(new Uint8Array(32)));
export const sha256 = async (text: string) => toHex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
export const newUserId = () => toHex(crypto.getRandomValues(new Uint8Array(14)));
