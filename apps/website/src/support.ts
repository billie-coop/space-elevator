/**
 * What space-elevator does on each store: the one source for the support
 * chart in the package README and on the docs site's Store support page.
 *
 * To change the chart, edit SUPPORT below and run `bun run support`, which
 * writes it into both. `docs.test.ts` fails while either copy is out of date.
 */

/** `yes`: space-elevator does it. `no`: it doesn't (yet). `none`: the store has no such thing. */
export type Mark = 'yes' | 'no' | 'none';

/** A mark, or a mark with a few words: the field, command or reason. */
export type Cell = Mark | readonly [Mark, string];

export interface Feature {
  readonly name: string;
  readonly apple: Cell;
  readonly play: Cell;
}

export interface Area {
  readonly title: string;
  /** One sentence on how this area is done, under the heading. */
  readonly how?: string;
  readonly features: ReadonlyArray<Feature>;
}

export const SUPPORT: ReadonlyArray<Area> = [
  {
    title: 'Listing text',
    how: 'Per locale in `stores/{ios,android}/metadata.json`, written by `push` and read by `pull`.',
    features: [
      { name: 'App name', apple: ['yes', '`name`'], play: ['yes', '`title`'] },
      { name: 'Subtitle', apple: ['yes', '`subtitle`'], play: 'none' },
      { name: 'Short description', apple: 'none', play: ['yes', '`shortDescription`'] },
      { name: 'Description', apple: ['yes', '`description`'], play: ['yes', '`fullDescription`'] },
      { name: 'Keywords', apple: ['yes', '`keywords`'], play: 'none' },
      { name: 'Promotional text', apple: ['yes', '`promotionalText`'], play: 'none' },
      {
        name: "What's New / release notes",
        apple: ['yes', '`whatsNew`, by `release`'],
        play: ['yes', '`whatsNew`, by `release`'],
      },
      { name: 'Website', apple: ['yes', '`marketingUrl`'], play: ['yes', '`contactWebsite`'] },
      {
        name: 'Support contact',
        apple: ['yes', '`supportUrl`'],
        play: ['yes', '`contactEmail`, `contactPhone`'],
      },
      {
        name: 'Privacy policy',
        apple: ['yes', '`privacyPolicyUrl`, `privacyPolicyText`'],
        play: ['no', "not in Play's API"],
      },
      { name: 'Default language', apple: 'no', play: ['yes', '`defaultLanguage`'] },
      { name: 'Adding a language', apple: 'yes', play: 'yes' },
    ],
  },
  {
    title: 'App details',
    how: 'Top-level fields in `metadata.json`, written by `push`.',
    features: [
      {
        name: 'Category',
        apple: ['yes', '`primaryCategory`, `secondaryCategory`'],
        play: ['no', "not in Play's API"],
      },
      { name: 'Copyright', apple: ['yes', '`copyright`'], play: 'none' },
      { name: 'Price', apple: ['yes', '`price`'], play: 'no' },
      { name: 'Availability (countries)', apple: ['yes', '`availability`'], play: 'no' },
      {
        name: 'Age rating / content rating',
        apple: ['yes', '`ageRating`'],
        play: ['no', 'questionnaire in Play Console'],
      },
      { name: 'Content rights', apple: ['yes', '`contentRights`'], play: 'none' },
      { name: 'App Privacy / Data safety', apple: 'no', play: 'no' },
    ],
  },
  {
    title: 'Screenshots, media and marketing assets',
    how: 'Image folders per locale and device, uploaded by `upload` when they differ from live.',
    features: [
      {
        name: 'Phone screenshots',
        apple: ['yes', 'iPhone 6.9", 6.5", 5.5"'],
        play: ['yes', 'phone'],
      },
      {
        name: 'Tablet screenshots',
        apple: ['yes', 'iPad 13", 12.9"'],
        play: ['yes', '7" and 10" tablet'],
      },
      { name: 'Watch screenshots', apple: ['yes', 'Apple Watch'], play: ['no', 'Wear OS'] },
      { name: 'TV screenshots', apple: 'no', play: 'no' },
      { name: 'Mac and Vision Pro screenshots', apple: 'no', play: 'none' },
      { name: 'Chromebook screenshots', apple: 'none', play: 'no' },
      { name: 'Preview video', apple: ['no', 'app previews'], play: ['yes', '`video` (YouTube)'] },
      { name: 'Feature graphic', apple: 'none', play: ['yes', '`feature-graphic` folder'] },
      { name: 'App icon', apple: ['none', 'comes from the build'], play: 'no' },
      { name: 'TV banner', apple: 'none', play: 'no' },
      { name: 'Custom product pages / custom store listings', apple: 'no', play: 'no' },
      { name: 'Product page optimization / store listing experiments', apple: 'no', play: 'no' },
      { name: 'In-App Events / promotional content', apple: 'no', play: 'no' },
    ],
  },
  {
    title: 'App Review',
    features: [
      { name: 'Review notes', apple: ['yes', '`review.notes`'], play: 'none' },
      { name: 'Review contact', apple: ['yes', '`review.contact*`'], play: 'none' },
      {
        name: 'Demo account / app access',
        apple: ['yes', '`review.demoAccount*`'],
        play: ['no', 'App access in Play Console'],
      },
      {
        name: 'Submit for review',
        apple: ['yes', '`submit-review`'],
        play: ['yes', '`submit-review`'],
      },
      { name: 'Messages with App Review', apple: 'no', play: 'none' },
    ],
  },
  {
    title: 'Versions, builds and releases',
    how: 'Commands `release`, `ship`, `submit-review`, `status` and `go-live`, and the same pieces in the library.',
    features: [
      {
        name: 'Create the next version',
        apple: ['yes', '`release`'],
        play: ['none', 'releases live on tracks'],
      },
      {
        name: 'Attach the build',
        apple: ['yes', '`release`'],
        play: ['none', 'uploading the build makes the release'],
      },
      { name: 'Build and upload builds', apple: 'no', play: 'no' },
      {
        name: 'Testing release notes',
        apple: ['no', 'TestFlight'],
        play: ['yes', 'internal track'],
      },
      {
        name: 'Promote to production',
        apple: 'none',
        play: ['yes', '`submit-review`, full or staged (`--rollout`)'],
      },
      {
        name: 'Read review and release state',
        apple: ['yes', '`status`'],
        play: ['yes', '`status`'],
      },
      {
        name: 'Release an approved version',
        apple: ['yes', '`go-live`'],
        play: ['no', 'no API: Publish changes in Play Console'],
      },
      {
        name: 'Wait until a version is live',
        apple: ['yes', '`go-live`'],
        play: ['yes', '`go-live`'],
      },
      {
        name: 'Phased release / staged rollout',
        apple: ['no', "reads it, doesn't set it"],
        play: 'no',
      },
    ],
  },
  {
    title: 'Reviews and ratings',
    features: [
      {
        name: 'Read customer reviews',
        apple: ['yes', '`reviews`'],
        play: ['yes', '`reviews`; older ones from report files'],
      },
      { name: 'Reply to a review', apple: ['yes', '`reply`'], play: ['yes', '`reply`'] },
      {
        name: 'Average of all ratings',
        apple: ['no', "not in Apple's API"],
        play: ['yes', '`stats`, from report files'],
      },
    ],
  },
  {
    title: 'Other',
    features: [
      { name: 'In-app purchases and subscriptions', apple: 'no', play: 'no' },
      { name: 'Testers and test groups', apple: 'no', play: 'no' },
      { name: 'Analytics', apple: 'no', play: 'no' },
      { name: 'Mac App Store apps', apple: 'no', play: 'none' },
    ],
  },
];

const SYMBOL: Record<Mark, string> = { yes: '✅', no: '❌', none: '—' };

const cell = (c: Cell): string =>
  typeof c === 'string' ? SYMBOL[c] : `${SYMBOL[c[0]]} ${c[1]}`.replace(/\|/g, '\\|');

/** The chart as Markdown, with each area under a heading of `level`. */
export const renderSupportChart = (level: 2 | 3): string => {
  const hashes = '#'.repeat(level);
  const legend =
    "✅ space-elevator does it · ❌ it doesn't yet: use the store's console · — the store has no such thing";
  const areas = SUPPORT.map((area) =>
    [
      `${hashes} ${area.title}`,
      ...(area.how ? [area.how] : []),
      [
        '| Feature | App Store | Google Play |',
        '| --- | --- | --- |',
        ...area.features.map((f) => `| ${f.name} | ${cell(f.apple)} | ${cell(f.play)} |`),
      ].join('\n'),
    ].join('\n\n'),
  );
  return [legend, ...areas].join('\n\n');
};

export const SUPPORT_START =
  '<!-- support-chart:start (generated: edit apps/website/src/support.ts, then run `bun run support`) -->';
export const SUPPORT_END = '<!-- support-chart:end -->';

/** `text` with the chart between its markers replaced by `chart`. */
export const withSupportChart = (text: string, chart: string): string => {
  const start = text.indexOf(SUPPORT_START);
  const end = text.indexOf(SUPPORT_END);
  if (start < 0 || end < start) throw new Error('support chart markers not found');
  return `${text.slice(0, start + SUPPORT_START.length)}\n\n${chart}\n\n${text.slice(end)}`;
};

/** The chart between the markers in `text`, or undefined when there are none. */
export const readSupportChart = (text: string): string | undefined => {
  const start = text.indexOf(SUPPORT_START);
  const end = text.indexOf(SUPPORT_END);
  return start < 0 || end < start
    ? undefined
    : text.slice(start + SUPPORT_START.length, end).trim();
};

/** Where each copy of the chart goes, from the repo root, with its heading level. */
export const SUPPORT_TARGETS: ReadonlyArray<{ readonly path: string; readonly level: 2 | 3 }> = [
  { path: 'packages/space-elevator/README.md', level: 3 },
  { path: 'apps/website/src/docs/support.md', level: 2 },
];
