import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			// Static files only: any web server (or Fastify's static plugin later) can host build/.
			// index.html doubles as the SPA fallback for /flights/[id].
			adapter: adapter({ fallback: 'index.html' })
		})
	],
});
