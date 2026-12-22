// New files that come by the thousand are almost always installed packages or build output that Git
// isn't told to ignore. Comparing copies leaves them out, and Review asks about them first.
const PACKAGES = new Set(['node_modules', 'bower_components', '.venv', 'venv', '__pycache__', '.next', '.nuxt', '.gradle', '.tox', '.turbo', '.parcel-cache', '.pytest_cache', '.mypy_cache']);
const MANY = 1000;
const MAX_FOLDERS = 20;

// files: paths Git doesn't know yet, with forward slashes.
// → keep: the ones worth looking at; aside: [{ path: 'web/node_modules/', count, packages }] ('' = all over the place)
export function setAside(files, many = MANY) {
  if (files.length <= many) return { keep: files, aside: [] };
  const packages = new Map(), aside = [];
  let keep = [];
  for (const file of files) {
    const parts = file.split('/'), at = parts.slice(0, -1).findIndex(p => PACKAGES.has(p));
    if (at < 0) { keep.push(file); continue; }
    const folder = parts.slice(0, at + 1).join('/') + '/';
    packages.set(folder, (packages.get(folder) ?? 0) + 1);
  }
  for (const [path, count] of packages) aside.push({ path, count, packages: true });
  while (keep.length > many) {
    // Go into the fullest folder for as long as it holds most of what is left.
    let path = '', inside = keep;
    while (aside.length < MAX_FOLDERS) {
      const folders = new Map();
      for (const file of inside) {
        const cut = file.indexOf('/', path.length);
        if (cut > 0) folders.set(file.slice(0, cut + 1), (folders.get(file.slice(0, cut + 1)) ?? 0) + 1);
      }
      const [next, count] = [...folders].reduce((a, b) => (b[1] > a[1] ? b : a), ['', 0]);
      if (!count || (path && count <= inside.length / 2)) break;
      path = next;
      inside = inside.filter(file => file.startsWith(path));
    }
    aside.push({ path, count: inside.length, packages: false });
    keep = path ? keep.filter(file => !file.startsWith(path)) : [];
  }
  return { keep, aside: aside.sort((a, b) => b.count - a.count) };
}

// What to put in .gitignore for them. Only folders whose name says what they are.
export const ignoreLines = aside => [...new Set(aside.filter(a => a.packages).map(a => a.path.split('/').at(-2) + '/'))];
