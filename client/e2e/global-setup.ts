import { execSync } from 'node:child_process'
import { E2E_MONGO_URL } from '../playwright.config.ts'

export default function seed() {
  execSync('npm run seed', {
    cwd: '../server',
    env: { ...process.env, NODE_ENV: 'test', MONGO_URL: E2E_MONGO_URL },
    stdio: 'ignore',
  })
}
