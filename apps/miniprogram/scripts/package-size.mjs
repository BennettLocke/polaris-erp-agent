// Measure every output file before WeChat's own compilation, which can expand JS.
const MAIN_LIMIT = 1850 * 1024;

export function checkMainPackage(app, files) {
  const roots = [...(app.subPackages ?? []), ...(app.subpackages ?? [])]
    .map(({ root }) => root.replace(/\/+$/, '') + '/');
  const main = files.filter(file => !roots.some(root => file.path.startsWith(root)));
  const bytes = main.reduce((total, file) => total + file.bytes, 0);
  if (bytes > MAIN_LIMIT) {
    const top = main.sort((a, b) => b.bytes - a.bytes).slice(0, 10)
      .map(file => `${file.path}  ${(file.bytes / 1024).toFixed(2)} KB (${file.bytes} bytes)`);
    throw new Error([
      `Main package ${(bytes / 1024).toFixed(2)} KB (${bytes} bytes) exceeds ${MAIN_LIMIT / 1024} KB (${MAIN_LIMIT} bytes)`,
      'Top 10 main package files:', ...top,
    ].join('\n'));
  }
  return bytes;
}
