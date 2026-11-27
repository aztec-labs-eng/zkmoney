// check_identity.mjs ETHERPLAN_INDEX MAIN_ETHP VAR_FILE SCOPE_JSON: the root's contracts whose inputs hash or address differ from the pulled state.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const [index, main, varFile, scopeFile] = process.argv.slice(2);
const ep = await import(pathToFileURL(index).href);
const { spec } = await ep.loadProject(main, { workspace: 'default', varFiles: [varFile] });
const resources = ep.prepareResources(spec, null, await ep.loadArtifacts(spec, main)).resources;
const state = JSON.parse(readFileSync(scopeFile, 'utf8')).state.resources;
const differ = resources.filter(r => r.kind === 'contract' && state[r.id]).filter(r => state[r.id].inputsHash.toLowerCase() !== r.inputsHash.toLowerCase() || state[r.id].address.toLowerCase() !== r.address.toLowerCase()).map(r => r.id);
console.log(JSON.stringify({ contracts: resources.filter(r => r.kind === 'contract' && state[r.id]).length, inputsDiffer: differ }));

