// Keep source files, audit notes and runtime state outside the public directory.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const output = path.resolve(root, 'dist');
const files = ['index.html', 'bitrix24.html', 'veeam.html', 'licensing.html', 'avtomatizaciya-excel.html', 'telegram-boty.html', 'vnedrenie-ii.html', 'sozdanie-saitov.html', 'telegram-mini-apps.html', 'seo.html', 'analitika-dannyh.html', 'ii-agenty.html', 'mashinnoe-obuchenie.html', 'kompyuternoe-zrenie.html', 'razrabotka-igr.html', 'free.html', 'faq.html', 'o-kompanii.html', 'privacy.html', 'data-deletion.html', '404.html', 'favicon.ico', 'robots.txt', 'sitemap.xml', 'llms.txt', '_headers', '_redirects', 'shared/nav.json'];

// Validate both the output location and inputs before replacing generated files.
if (path.dirname(output) !== root || path.basename(output) !== 'dist') throw new Error('Invalid build directory');
if (fs.existsSync(output) && fs.lstatSync(output).isSymbolicLink()) throw new Error('dist must not be a symlink');

// Run after build-news so generated articles receive the same static navigation.
if (process.argv.includes('--inline-partials')) {
  const partials = ['header', 'footer'].map(name => ({
    placeholder: new RegExp(`<div id="site-${name}">\\s*</div>`, 'g'),
    html: `<div id="site-${name}">${fs.readFileSync(path.join(output, 'partials', `${name}.html`), 'utf8')}</div>`
  }));
  const includeVersion = require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(output, 'assets/include-partials.js'))).digest('hex').slice(0, 16);
  let changed = 0;
  function inlinePartials(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error('Build output must not contain symlinks');
      if (entry.isDirectory()) {
        if (file !== path.join(output, 'partials')) inlinePartials(file);
      } else if (entry.name.endsWith('.html')) {
        const original = fs.readFileSync(file, 'utf8');
        let html = original;
        for (const partial of partials) html = html.replace(partial.placeholder, () => partial.html);
        html = html.replace(/src="\/assets\/include-partials\.js(?:\?v=[^"]*)?"/g, 'src="/assets/include-partials.js?v=' + includeVersion + '"');
        for (const partial of partials) {
          if (html.split(partial.html).length !== 2) {
            throw new Error('Shared navigation differs from its partial in ' + path.relative(output, file));
          }
        }
        html = html.replace(/\s*<meta name="nexcel-page-version" content="[^"]*"\s*\/?>/g, '');
        const pageVersion = require('node:crypto').createHash('sha256').update(html.replace(/\r\n/g, '\n')).update(fs.readFileSync(path.join(output, 'assets/styles.css'))).digest('hex').slice(0, 16);
        html = html.replace('</head>', '<meta name="nexcel-page-version" content="' + pageVersion + '" />\n</head>');
        if (html !== original) {
          fs.writeFileSync(file, html);
          changed++;
        }
      }
    }
  }
  inlinePartials(output);
  const images = require('./lib/published-images.cjs').referencedImages(output);
  const assets = path.join(output, 'assets');
  for (const file of fs.readdirSync(assets, { recursive: true })) {
    if (/\.png$/i.test(file) && !images.has('/assets/' + file.split(path.sep).join('/'))) {
      fs.unlinkSync(path.join(assets, file));
    }
  }
  console.log(`Shared partials inlined in ${changed} page(s)`);
  return;
}

// Vendor cards and the marquee are generated from content/vendors.json into the source pages.
require('./lib/vendors.cjs').syncSources();

// Every published page must also be whitelisted for deployment, or Cloudflare would not serve it.
const assetsIgnore = fs.readFileSync(path.join(root, '.assetsignore'), 'utf8');
for (const file of files.filter(name => name.endsWith('.html'))) {
  if (!assetsIgnore.split(/\r?\n/).includes('!/' + file)) throw new Error(file + ' is missing from .assetsignore');
}

const publicFiles = new Set([...files, '.assetsignore']);
function collectAssets(relative) {
  for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
    const child = path.join(relative, entry.name);
    if (entry.isSymbolicLink()) throw new Error('Public assets must not be symlinks');
    if (entry.isDirectory()) collectAssets(child);
    else publicFiles.add(child);
  }
}
collectAssets('assets');
collectAssets('partials');
for (const file of publicFiles) fs.accessSync(path.join(root, file));
fs.accessSync(path.join(root, 'assets/styles.css'));

// Preserve directory handles held by Wrangler on Windows; remove only stale files.
function prune(relative = '') {
  const directory = path.resolve(output, relative);
  if (directory !== output && !directory.startsWith(output + path.sep)) throw new Error('Invalid output path');
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const child = path.join(relative, entry.name);
    if (entry.isSymbolicLink()) throw new Error('Build output must not contain symlinks');
    if (entry.isDirectory()) prune(child);
    else if (!publicFiles.has(child)) fs.unlinkSync(path.join(output, child));
  }
}
fs.mkdirSync(output, { recursive: true });
prune();
for (const file of publicFiles) {
  const target = path.join(output, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(root, file), target);
}
console.log('Public site built in dist/');
