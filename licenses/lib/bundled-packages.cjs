// CommonJS, so that next.config.ts can load it on every Node 20 release (requiring an ES module needs 20.19).
// The npm packages whose code a production build of the interface compiles into a chunk, read from the build itself and
// checked against licenses/policy.json: a webpack plugin (used by frontend/next.config.ts) that fails the build on a
// package the policy does not list. It sees modules, so code that a package copied into its own files is not visible.

/** The package a module's file belongs to (`next/dist/compiled/<dir>` counts as its own), or undefined for our own files. */
function packageOf(resource) {
  const path = resource.split('!').pop().split('?')[0].replaceAll('\\', '/'); // loaders, queries, Windows separators
  const at = path.lastIndexOf('/node_modules/');
  if (at < 0) return undefined;
  const inside = path.slice(at + '/node_modules/'.length);
  const compiled = /^next\/dist\/compiled\/(?:@[^/]+\/)?[^/]+/.exec(inside);
  return compiled ? compiled[0] : /^(?:@[^/]+\/)?[^/]+/.exec(inside)[0];
}

/** One problem for each package among `resources` that the policy does not account for. */
function checkBundled(resources, policy) {
  const vendored = new Set((policy.embedded ?? []).flatMap((e) => e.modules ?? []));
  const problems = [];
  for (const name of [...new Set(resources.map(packageOf).filter(Boolean))].sort()) {
    const compiled = name.startsWith('next/dist/compiled/');
    if (compiled ? vendored.has(name) : policy.npm[name]) continue;
    problems.push(`${name} is compiled into the interface but ${compiled ? "no 'embedded' entry of licenses/policy.json names it in 'modules'" : "is not in 'npm' of licenses/policy.json"}: review its licence and add it`);
  }
  return problems;
}

/** The file of every module in a chunk, including those webpack concatenated into another module. */
function chunkResources(compilation) {
  const files = [];
  const add = (module) => {
    if (module.modules) for (const inner of module.modules) add(inner);
    else files.push(module.resource ?? module.nameForCondition?.() ?? module.identifier());
  };
  for (const chunk of compilation.chunks) for (const module of compilation.chunkGraph.getChunkModulesIterable(chunk)) add(module);
  return files;
}

class BundledPackagesPlugin {
  constructor(policy) {
    this.policy = policy;
  }
  apply(compiler) {
    compiler.hooks.thisCompilation.tap('BundledPackages', (compilation) => {
      compilation.hooks.afterSeal.tap('BundledPackages', () => {
        const resources = chunkResources(compilation);
        if (process.env.CHESSPROBE_LIST_BUNDLED) console.log([...new Set(resources.map(packageOf).filter(Boolean))].sort().join('\n'));
        for (const problem of checkBundled(resources, this.policy)) compilation.errors.push(new compiler.webpack.WebpackError(problem));
      });
    });
  }
}

module.exports = { packageOf, checkBundled, chunkResources, BundledPackagesPlugin };
