import {readFileSync,writeFileSync} from 'node:fs';
const dir=new URL('../public/agent-plugin/',import.meta.url);
const catalog=readFileSync(new URL('tools.mjs',dir),'utf8').replace('export const LEDGER_TOOLS','const LEDGER_TOOLS');
const source=readFileSync(new URL('server.mjs',dir),'utf8').replace("import {LEDGER_TOOLS} from './tools.mjs';",catalog);
writeFileSync(new URL('private-ledger.mjs',dir),source);
console.log('Packaged standalone MCP plugin: public/agent-plugin/private-ledger.mjs');
