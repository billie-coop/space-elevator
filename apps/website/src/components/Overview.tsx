const FEATURES = [
  {
    command: 'pull',
    text: 'Writes the live listings into stores/ios/metadata.json and stores/android/metadata.json.',
  },
  {
    command: 'push',
    text: 'Shows a field-by-field diff against the live listings, and writes it after you confirm.',
  },
  {
    command: 'upload',
    text: 'Uploads screenshots from folders, skipping the sets that already match.',
  },
  {
    command: 'release',
    text: "Creates or reuses the App Store version, attaches the build and writes What's New. Sets Play's release notes.",
  },
  {
    command: 'ship',
    text: 'release, push and upload as one plan, waiting for App Store Connect to process the build.',
  },
  {
    command: 'reviews',
    text: 'Reads customer reviews from both stores, as text or JSON, and replies to one after showing you the reply.',
  },
];

const PLAN = `$ npx space-elevator push --dry-run

========== STORE PUSH — ./stores ==========

🍎 App Store version 1.2.0 (editable)
   ~ ios.en-US.subtitle
       "Lists that keep up"
     → "Lists that keep pace"
   ~ ios.en-US.whatsNew
       "Version 1.1.0: sharing."
     → "Version 1.2.0: lists sync faster."

🤖 Play
   ~ android.en-US.whatsNew
       "Version 1.1.0: sharing."
     → "Version 1.2.0: lists sync faster."

3 change(s). --dry-run — nothing written.`;

function Plan() {
  return (
    <pre className="terminal" aria-label="Example output of push --dry-run">
      <code>
        {PLAN.split('\n').map((line, i) => {
          const kind = /^\s+~ /.test(line)
            ? 'out-change'
            : /^\s+→ /.test(line)
              ? 'out-add'
              : line.startsWith('$')
                ? 'out-prompt'
                : undefined;
          return (
            <span key={i} className={kind}>
              {line}
              {'\n'}
            </span>
          );
        })}
      </code>
    </pre>
  );
}

export function Overview() {
  return (
    <>
      <section className="hero">
        <div>
          <h1>space-elevator</h1>
          <p className="hero-lead">
            App Store and Google Play listings, screenshots and release notes, kept as files next to
            your app. A diff before every write, and one <code>ship</code> command.
          </p>
          <p className="hero-pitch">
            We use it ourselves for our apps, and it works for us. If it's useful to you, use it, or
            base your own tooling on it.
          </p>
          <pre className="install">
            <code>npm install --save-dev @billie-coop/space-elevator</code>
          </pre>
          <div className="hero-actions">
            <a className="button-primary" href="#getting-started">
              Get started
            </a>
            <a className="button-secondary" href="#commands">
              Commands
            </a>
            <a className="button-secondary" href="api/index.html">
              API reference
            </a>
          </div>
        </div>
        <Plan />
      </section>

      <section className="overview-section">
        <h2>What it does</h2>
        <div className="feature-grid">
          {FEATURES.map((f) => (
            <a key={f.command} className="feature" href={`#commands/${f.command}`}>
              <code>{f.command}</code>
              <p>{f.text}</p>
            </a>
          ))}
        </div>
      </section>

      <section className="overview-section overview-columns">
        <div>
          <h2>Who it's for</h2>
          <p>
            Teams that ship iOS and Android apps and want their store listings reviewed like code:
            in a pull request, with a diff, in the same repo as the app. It's a command line for
            people and CI, and a TypeScript library built on{' '}
            <a href="https://effect.website">Effect</a> for anyone building their own store tooling.
          </p>
        </div>
        <div>
          <h2>Where it stops</h2>
          <ul>
            <li>
              With managed publishing on Google Play, you still publish approved changes in Play
              Console. <a href="#commands/go-live">go-live</a> waits for them to go live.
            </li>
            <li>It doesn't build, sign or upload builds.</li>
            <li>Mac App Store apps aren't supported yet.</li>
          </ul>
        </div>
      </section>
    </>
  );
}
