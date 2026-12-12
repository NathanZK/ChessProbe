// Lists the npm packages (and modules vendored inside Next.js) that the source maps of a production build name:
//   node licenses/lib/bundle-packages.mjs <directory with .map files>
// Use it to re-check the exclusions in licenses/policy.json after a dependency change; see licenses/README.md. Source maps are
// not complete (some bundled packages appear only by a relative path), so this is evidence, not proof.
import { listSourceMapPackages } from './npm-inventory.mjs';

const dir = process.argv[2];
if (!dir) {
  console.error('usage: node licenses/lib/bundle-packages.mjs <directory with .map files>');
  process.exit(2);
}
for (const name of listSourceMapPackages(dir)) console.log(name);
