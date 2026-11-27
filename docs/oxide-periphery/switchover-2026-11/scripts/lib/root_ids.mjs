// root_ids.mjs ETHERPLAN_INDEX MAIN_ETHP VAR_FILE: the resource IDs that a root declares with these variables.
import { pathToFileURL } from 'node:url';
const [etherplanIndex, main, varFile] = process.argv.slice(2);
const { loadProject } = await import(pathToFileURL(etherplanIndex).href);
const { spec } = await loadProject(main, { workspace: 'default', varFiles: [varFile] });
const ids = spec.modules.instances.flatMap(i => Object.values(i.resources).flatMap(byName => Object.values(byName)));
console.log(JSON.stringify(ids.sort()));

