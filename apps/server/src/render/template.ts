/**
 * `{{token}}` interpolation against a typed context. Deliberately not a template
 * *language*: no expressions, no loops, no arbitrary code — a self-hosted app
 * where the operator edits templates in a textarea should not be able to turn a
 * newsletter into a sandbox escape.
 *
 * Two forms:
 *   {{title}}                       — substitute, empty string when absent
 *   {{#year}} ({{year}}){{/year}}   — keep the body only when the token has a value
 */

export type TemplateContext = Record<string, string | number | null | undefined>

// ponytail: conditional blocks do not nest — the inner {{/x}} would close the
// outer block. Every shipped template is one level deep; make this a real parser
// only if someone actually needs nesting.
const BLOCK_RE = /\{\{#(\w+)\}\}([\s\S]*?)\{\{\/\1\}\}/g
const TOKEN_RE = /\{\{(\w+)\}\}/g

/** 0 and '' count as absent — "(0)" and " ()" are never what the author meant. */
function present(value: TemplateContext[string]): boolean {
  return value !== null && value !== undefined && value !== '' && value !== 0
}

export function renderTemplate(template: string, ctx: TemplateContext): string {
  return template
    .replace(BLOCK_RE, (_, token: string, body: string) => (present(ctx[token]) ? body : ''))
    .replace(TOKEN_RE, (_, token: string) => String(ctx[token] ?? ''))
}

/**
 * Tokens a template references that the context will never supply. Returned to
 * the editor on save, because a typo renders as nothing at all — the one failure
 * mode of a substitution engine that gives no error.
 */
export function unknownTokens(template: string, allowed: readonly string[]): string[] {
  const found = new Set<string>()
  for (const [, token] of template.matchAll(/\{\{[#/]?(\w+)\}\}/g)) {
    if (token && !allowed.includes(token)) found.add(token)
  }
  return [...found]
}
