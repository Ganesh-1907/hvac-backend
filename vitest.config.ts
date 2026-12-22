import swc from 'unplugin-swc'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { globals: true, include: ['test/**/*.test.ts'], globalSetup: './test/global-setup.ts', setupFiles: ['./test/env.ts'], maxWorkers: 4, testTimeout: 30000, hookTimeout: 30000 },
  plugins: [swc.vite({ module: { type: 'es6' }, jsc: { target: 'es2022', parser: { syntax: 'typescript', decorators: true }, transform: { legacyDecorator: true, decoratorMetadata: true } } })],
})
