import { defineWranglerConfig } from "wrangler/experimental-config";

export default defineWranglerConfig({
	// Smaller upload; source maps keep stack traces readable.
	minify: true,
	uploadSourceMaps: true,
	// The JavaScript parser is unused here, see the shim.
	alias: { meriyah: "./src/shims/meriyah.ts" },
});
