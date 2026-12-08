import { build } from 'esbuild';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const output = '../static/console';
const bundle = await build({
  entryPoints: ['src/main.tsx'],
  bundle: true,
  minify: true,
  legalComments: 'linked',
  format: 'esm',
  outdir: output,
  entryNames: 'assets/console-[hash]',
  metafile: true,
  write: false,
});

const script = Object.keys(bundle.metafile.outputs).find(file => file.endsWith('.js'));
const style = bundle.metafile.outputs[script].cssBundle;
const template = await readFile('index.html', 'utf8');
const html = template.replace('__CONSOLE_JS__', path.relative(output, script))
  .replace('__CONSOLE_CSS__', path.relative(output, style));

await rm(path.join(output, 'assets'), { recursive: true, force: true });
await mkdir(path.join(output, 'assets'), { recursive: true });
for (const file of bundle.outputFiles) await writeFile(file.path, file.contents);
await writeFile(path.join(output, 'index.html'), html);
