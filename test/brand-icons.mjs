import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {inflateSync} from 'node:zlib';
const read=path=>readFileSync(new URL('../'+path,import.meta.url));
let checks=0;const check=(v,m)=>{assert.ok(v,m);checks++;};
const svg=read('public/icon.svg').toString();
check(svg.includes('资产追踪站图标') && svg.includes('<path') && svg.includes('viewBox="0 0 512 512"'), 'Original chart mark');
check(read('public/favicon.svg').toString()===svg,'Favicon uses same vector');
check(!/<script|<foreignObject|<text\b|href="https?:/.test(svg), 'Self-contained artwork');
const maskSvg=read('public/icon-maskable.svg').toString();
check(maskSvg === svg, 'Maskable uses the safe-area chart mark');
check(Buffer.byteLength(svg)<16000,'Small sidebar portrait under 16KB; original art not loaded at startup');
for(const [file,size] of [['favicon-16.png',16],['favicon-32.png',32],['favicon-48.png',48],['apple-touch-icon.png',180],['icon-192.png',192],['icon-256.png',256],['icon-512.png',512],['icon-maskable-192.png',192],['icon-maskable-512.png',512]]){
  const png=read('public/'+file);
  check(png.readUInt32BE(0)===0x89504e47&&png.readUInt32BE(16)===size&&png.readUInt32BE(20)===size,`${file} dimensions`);
  {
    // Decode only alpha to prove no translucent corner on iOS/Android.
    check(png[24]===8&&[2,6].includes(png[25]),`${file} truecolor export`);
    const bpp=png[25]===6?4:3,parts=[];
    for(let at=8;at<png.length;){const n=png.readUInt32BE(at);if(png.toString('ascii',at+4,at+8)==='IDAT')parts.push(png.subarray(at+8,at+8+n));at+=n+12;}
    const raw=inflateSync(Buffer.concat(parts)),stride=size*bpp;
    let previous=Buffer.alloc(stride),offset=0,opaque=true,clear=false,ink=false;
    const paeth=(a,b,c)=>{const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c;};
    for(let y=0;y<size;y++){
      const filter=raw[offset++],row=Buffer.alloc(stride);
      for(let x=0;x<stride;x++){
        const a=x>=bpp?row[x-bpp]:0,b=previous[x],c=x>=bpp?previous[x-bpp]:0;
        row[x]=(raw[offset++]+(filter===0?0:filter===1?a:filter===2?b:filter===3?Math.floor((a+b)/2):paeth(a,b,c)))&255;
        if(bpp===4&&x%4===3){if(row[x]!==255)opaque=false;if(row[x]===0)clear=true;if(row[x]===255)ink=true;}
      }
      previous=row;
    }
    check(opaque,`${file} opaque full-bleed background`);
  }
}
check(read('desktop/icon.png').equals(read('public/icon-512.png')),'Desktop PNG matches web');
const ico=read('desktop/icon.ico');check(ico.equals(read('public/favicon.ico')),'Browser ICO matches Windows');
check(ico.readUInt16LE(0)===0&&ico.readUInt16LE(2)===1&&ico.readUInt16LE(4)===5,'ICO format and five sizes');
for(const [i,name] of ['favicon-16.png','favicon-32.png','favicon-48.png','icon-192.png','icon-256.png'].entries()){
  const at=6+i*16,n=ico.readUInt32LE(at+8),offset=ico.readUInt32LE(at+12);
  check(ico.subarray(offset,offset+n).equals(read('public/'+name)),`ICO ${name} content`);
}
const manifest=JSON.parse(read('public/manifest.webmanifest'));
check(manifest.start_url==='/'&&manifest.scope==='/'&&manifest.name==='资产追踪站','Installed app identity unchanged');
check(manifest.icons.length===4&&manifest.icons.every(i=>i.src.endsWith('?v=brand-open-ledger-1')),'Manifest cache versions');
const html=read('public/index.html').toString(),app=read('public/app.js').toString();
check(html.includes('apple-touch-icon.png?v=brand-open-ledger-1')&&html.includes('manifest.webmanifest?v=stable-live-20261101-1'),'Apple artwork unchanged; updated manifest cache version');
check(app.includes('class="tl-brand"')&&app.includes('icon.svg?v=brand-open-ledger-1'),'Terminal header preserves brand identity');
check(read('desktop/package.json').toString().includes('"signAndEditExecutable": true'),'Executable icon resource editing enabled');
console.log(`Brand icons: ${checks} checks passed; dimensions, opaque Apple/maskable, shared SVG/PNG/ICO, cache links, desktop resources.`);
