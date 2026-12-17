import { defineConfig, loadEnv } from 'vite'
import { configDefaults } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { auvDevPlugin } from './server/auvMiddleware.js'

export default defineConfig(({ mode }) => ({
  test: { exclude: [...configDefaults.exclude, 'server/**/*.test.mjs', 'scripts/interest-pilot/**/*.test.mjs'] },
  plugins: [react(), auvDevPlugin(loadEnv(mode, process.cwd(), ''))],
}))
