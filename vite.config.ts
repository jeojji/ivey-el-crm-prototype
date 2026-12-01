import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { localAiPlugin } from './server/localAi';

// base './' makes asset paths relative, so the built app works at any
// GitHub Pages repository path (https://<user>.github.io/<repo>/).
// localAiPlugin adds /local-ai/* to the local dev/preview server only. The GitHub Pages build is
// static files, so local AI doesn't exist there (and VITE_DEMO_MODE=true says so in the UI).
// Copilot settings (from Ivey IT) are read from .env.local, which is never committed. See SETUP-COPILOT.md.
export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [react(), tailwindcss(), localAiPlugin({ env: loadEnv(mode, process.cwd(), ['COPILOT_', 'AI_PROVIDER']) })],
}));
