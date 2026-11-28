// Read-only validation of the freshly built Windows executables.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {NtExecutable,NtExecutableResource} from 'pe-library';
import {Resource} from 'resedit';
const png=readFileSync(new URL('../public/icon-256.png',import.meta.url));
const pkg=JSON.parse(readFileSync(new URL('../desktop/package.json',import.meta.url),'utf8'));
const build=new URL(pkg.build.directories.output+'/',new URL('../desktop/',import.meta.url));
for(const path of [new URL('win-unpacked/资产追踪站.exe',build),new URL(`资产追踪站-${pkg.version}-便携版.exe`,build)]){
  const exe=NtExecutable.from(readFileSync(path),{ignoreCert:true});
  const resources=NtExecutableResource.from(exe);
  const groups=Resource.IconGroupEntry.fromEntries(resources.entries);
  assert.ok(groups.length>0,'Executable contains no icon group');
  const icons=resources.entries.filter(e=>e.type===3);
  assert.ok(icons.some(e=>Buffer.from(e.bin).equals(png)),`${path} contains stale or missing new icon`);
  assert.ok(groups.some(g=>g.icons.length===5),'Windows executable must embed all five icon sizes');
  console.log(`${path}: embedded new 256px icon verified (${groups.length} icon groups)`);
}
