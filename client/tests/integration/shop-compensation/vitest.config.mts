import { defineConfig } from 'vitest/config'

const socket = process.env.SAV_FIXTURE_SOCKET
if (!socket || !/^\/tmp\/sav-handlers-[a-zA-Z0-9_-]+$/.test(socket)) {
  throw new Error('Démarrer la recette avec run.py')
}

export default defineConfig({
  envDir: socket,
  test: {
    environment: 'node',
    include: [
      'tests/integration/shop-compensation/handlers.fixture.ts',
      'tests/unit/api/shop-compensation/{code,refund}.spec.ts',
    ],
    testTimeout: 15000,
  },
})
