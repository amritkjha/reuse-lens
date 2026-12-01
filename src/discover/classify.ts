const TEST_FILE = /\.(test|spec|stories|story|cy|e2e)\.[cm]?[jt]sx?$/
const TEST_DIR = /(^|\/)(__tests__|__mocks__|__fixtures__|__stories__|e2e|cypress|tests?)\//

/**
 * Tests, stories and mocks. Their declarations are not reusable code, and a
 * test importing a component is not a real use of it, so the inventory skips
 * both their items and their imports when counting usage.
 */
export function isTestOrStory(path: string): boolean {
  return TEST_FILE.test(path) || TEST_DIR.test(path)
}
