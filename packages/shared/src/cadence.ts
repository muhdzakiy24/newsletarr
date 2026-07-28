import { z } from 'zod'

/**
 * How much time one issue covers. Everything period-shaped hangs off this:
 * the item window, the `{{sectionLabel}}` wording, and the issue key that makes
 * publishing idempotent. A busy server wants weekly, a quiet one monthly.
 *
 * This lives in its own module rather than in `newsletter.ts` because both
 * `newsletter.ts` and `discord.ts` need it — a Discord target stores the cadence
 * it publishes on — and `newsletter.ts` already imports `DiscordEmbed` from
 * `discord.ts`. Importing back would close a cycle, and these schemas are built
 * at module scope, so the second module to load would call `.default()` on an
 * uninitialised binding and throw at import time.
 */
export const Cadence = z.enum(['weekly', 'monthly'])
export type Cadence = z.infer<typeof Cadence>
