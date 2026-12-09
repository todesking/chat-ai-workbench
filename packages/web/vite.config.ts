import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { apiProxy, parseAllowedHosts } from "./dev-proxy.ts";

// The root `pnpm dev` passes its arguments to the API server too, so the dev
// server's address is taken from the environment instead of `--host`.
const devHost = process.env.CAW_DEV_HOST || undefined;
const allowedHosts = parseAllowedHosts(process.env.CAW_DEV_ALLOWED_HOSTS);

export default defineConfig({
	plugins: [react(), tailwindcss()],
	build: {
		rolldownOptions: {
			output: {
				codeSplitting: {
					// React is needed by every page; keeping it apart keeps the entry
					// chunk under the size warning limit.
					groups: [
						{
							name: "react",
							test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
						},
					],
				},
			},
		},
	},
	server: {
		...(devHost === undefined ? {} : { host: devHost }),
		allowedHosts,
		proxy: {
			"/api": apiProxy("http://localhost:8787", { allowedHosts }),
		},
	},
});
