// Versionne les fichiers de l'application dans index.html pour que le navigateur
// recharge toujours un ensemble cohérent après une mise à jour (GitHub Pages met chaque
// fichier en cache 10 minutes, séparément).
//
// - chaque module de js/ reçoit une entrée dans l'importmap : "./js/x.js" -> "./js/x.js?v=<empreinte>"
// - la feuille de style et le script principal reçoivent aussi ?v=<empreinte>
//
// À lancer avant chaque commit :  node tools/stamp.mjs
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const hash = (file) => createHash('sha1').update(readFileSync(join(root, file))).digest('hex').slice(0, 8);

function walk(dir) {
  return readdirSync(join(root, dir)).flatMap((name) => {
    const rel = `${dir}/${name}`;
    return statSync(join(root, rel)).isDirectory() ? walk(rel) : rel.endsWith('.js') ? [rel] : [];
  });
}

const modules = walk('js').sort();
const imports = { three: './vendor/three/three.module.js' };
for (const f of modules) imports[`./${f}`] = `./${f}?v=${hash(f)}`;

const indexPath = join(root, 'index.html');
let html = readFileSync(indexPath, 'utf8');
const map = JSON.stringify({ imports }, null, 2).replace(/\n/g, '\n    ');
html = html.replace(/<script type="importmap">[\s\S]*?<\/script>/, `<script type="importmap">\n    ${map}\n  </script>`);
html = html.replace(/href="css\/style\.css(\?v=\w+)?"/, `href="css/style.css?v=${hash('css/style.css')}"`);
html = html.replace(/src="js\/main\.js(\?v=\w+)?"/, `src="js/main.js?v=${hash('js/main.js')}"`);
// Numéro de version du site : empreinte de tous les fichiers versionnés + nouveautés.
// La page le compare à version.json (lu sans cache) et se recharge si le site a changé.
const build = createHash('sha1')
  .update([...modules, 'css/style.css', 'CHANGELOG.md'].map((f) => f + ':' + hash(f)).join('\n'))
  .update(html.replace(/window\.fmBuild = '[^']*';/, '')) // la page elle-même (sans son propre numéro)
  .digest('hex').slice(0, 10);
html = html.replace(/window\.fmBuild = '[^']*';/, `window.fmBuild = '${build}';`);
writeFileSync(indexPath, html);
writeFileSync(join(root, 'version.json'), JSON.stringify({ build }) + '\n');
console.log(`index.html : ${modules.length} modules versionnés, version du site ${build}.`);
