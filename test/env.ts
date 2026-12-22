import 'reflect-metadata'
process.env.APP_ENV = 'test'
process.env.APP_SECRET = 'test-secret-test-secret-test-secret'
process.env.DATABASE_URL = `${process.env.TEST_DATABASE_URL ?? 'postgres://hvac:hvac@localhost:5432/hvac_test'}_${process.env.VITEST_POOL_ID ?? 1}`
process.env.ALLOWED_ORIGINS = 'http://localhost:3000'
process.env.UPLOAD_DIR = `/tmp/hvac-test-uploads-${process.env.VITEST_POOL_ID ?? 1}`
process.env.PAYMENT_GATEWAY = 'fake'
process.env.STORAGE = 'local'
