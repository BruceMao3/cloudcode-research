export function resolveKey(
  configValue: string | undefined,
  envFallback: string,
): string | undefined {
  if (configValue) {
    const match = configValue.match(/^\$\{(.+)\}$/)
    if (match) return process.env[match[1]] || undefined
    return configValue
  }
  return process.env[envFallback] || undefined
}
