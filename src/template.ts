// Templates: renders `{{ dotted.path }}` against a scope. No expressions, filters or defaults.
// A missing path is an error, non-strings render as JSON, and the result is pasted raw.

export const TEMPLATE = /\{\{\s*([^{}]*?)\s*\}\}/g

export type RenderResult = { ok: true, text: string } | { ok: false, error: string }

/** Every dotted path a template refers to, split into its segments. */
export function references(text: string): string[][] {
  return [...text.matchAll(TEMPLATE)].map((m) => m[1].split('.'))
}

export function render(text: string, scope: Record<string, unknown>): RenderResult {
  let error: string | null = null
  const out = text.replace(TEMPLATE, (_, path: string) => {
    const value = lookup(scope, path.split('.'))
    if (value === undefined) {
      error ??= `template {{${path}}}: no such value`
      return ''
    }
    return typeof value === 'string' ? value : JSON.stringify(value)
  })
  return error ? { ok: false, error } : { ok: true, text: out }
}

/** Walks a dotted path. A string with path left over (a node's output) is parsed as JSON on demand. */
function lookup(scope: Record<string, unknown>, path: string[]): unknown {
  let value: unknown = scope
  for (const key of path) {
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value)
      } catch {
        return undefined
      }
    }
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, key)) return undefined
    value = (value as Record<string, unknown>)[key]
  }
  return value
}
