import { randomUUID } from 'node:crypto'
import { CollageLayout, SECTION_META, SectionKind, TemplateConfig } from '@newsletarr/shared'
import { db, schema } from '../db/index.js'

/**
 * Seeds one template per section and a conservative starter retention rule on
 * first boot, so the UI has something real to edit instead of empty state.
 * Existing rows are never touched.
 */
export function seedDefaults(log: (msg: string) => void = console.log): void {
  const existingTemplates = db.select({ id: schema.templates.id }).from(schema.templates).all()
  if (existingTemplates.length === 0) {
    const now = Date.now()
    for (const section of SectionKind.options) {
      const meta = SECTION_META[section]
      // `{{sectionLabel}}` and `{{periodLabel}}` rather than hardcoded "month"
      // wording, so switching a target to weekly does not require re-editing
      // every template.
      const config: TemplateConfig = TemplateConfig.parse({
        titleTemplate: '{{emoji}} {{sectionLabel}} — {{periodLabel}}',
        introTemplate:
          section === 'leaving'
            ? 'Last chance — these titles are scheduled to leave {{serverName}}. Watch them before they go.'
            : section === 'upcoming'
              ? 'On the way:'
              : '',
        itemTemplate:
          section === 'leaving'
            ? '**{{title}}**{{#seasonLabel}} {{seasonLabel}}{{/seasonLabel}} — leaves {{leavingDate}}'
            : section === 'upcoming'
              ? '**{{title}}**{{#seasonLabel}} {{seasonLabel}}{{/seasonLabel}} — {{releaseDate}}'
              : '**{{title}}**{{#seasonLabel}} {{seasonLabel}}{{/seasonLabel}}{{#year}} ({{year}}){{/year}}',
        color: meta.defaultColor,
        maxItems: 30,
        collage: CollageLayout.parse({ badge: section === 'leaving' ? 'leavingDate' : 'none' }),
      })

      db.insert(schema.templates)
        .values({
          id: randomUUID(),
          name: `Default — ${meta.label}`,
          section,
          enabled: true,
          configJson: JSON.stringify(config),
          createdAt: now,
          updatedAt: now,
        })
        .run()
    }
    log(`seeded ${SectionKind.options.length} default templates`)
  }

  const existingRules = db.select({ id: schema.retentionRules.id }).from(schema.retentionRules).all()
  if (existingRules.length === 0) {
    const now = Date.now()
    // Suggest-only, and deliberately cautious: old, unwatched, unloved movies.
    db.insert(schema.retentionRules)
      .values({
        id: randomUUID(),
        name: 'Stale movies — added over 6 months ago, unwatched for 3',
        enabled: false,
        priority: 100,
        action: 'suggest',
        graceDays: 14,
        minNoticeDays: 7,
        filterJson: JSON.stringify({
          kinds: ['movie'],
          libraryIds: [],
          addedBeforeDays: 180,
          noPlaysInDays: 90,
          maxPlaysTotal: null,
          excludeFavorites: true,
          // Empty, not ['Keep Forever']: collection membership is not synced yet, so
          // `scanForCandidates` skips any rule carrying this filter. Seeding it means
          // enabling the starter rule does nothing at all — the worst possible first
          // interaction. Add the shield back when milestone 2 syncs collections.
          excludeCollections: [],
          excludeGenres: [],
          maxCommunityRating: null,
          minSizeBytes: null,
        }),
        createdAt: now,
        updatedAt: now,
      })
      .run()
    log('seeded starter retention rule (disabled — review it before enabling)')
  }
}
