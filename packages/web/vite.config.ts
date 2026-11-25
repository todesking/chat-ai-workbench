import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { apiProxy } from "./dev-proxy.ts";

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
		proxy: {
			"/api": apiProxy("http://localhost:8787"),
		},
	},
});
