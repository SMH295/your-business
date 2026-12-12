import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "yourbusiness-api",
		compatibilityDate: "2026-11-10",
		entrypoint,
		domains: ["api.yourbusinesspos.com"],
		env: {
			DB: bindings.d1({ name: "yourbusiness-db", id: "84892e85-98c6-48f2-a2dd-715b59f1c8f5" }),
			// Llave de Resend para enviar los códigos de recuperación. El valor vive en Cloudflare, no aquí.
			RESEND_API_KEY: bindings.secret(),
		},
	},
});
