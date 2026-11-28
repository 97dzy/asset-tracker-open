import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const app=readFileSync(process.argv[2]||new URL('../public/app.js',import.meta.url),'utf8');
const css=readFileSync(process.argv[3]||new URL('../public/terminal-theme.css',import.meta.url),'utf8');
const start=app.indexOf('function switchAllocationView('),end=app.indexOf('\n}',start)+2;
assert(start>=0);
const gateStart=app.indexOf('function allowMotion()'),gateEnd=app.indexOf('\n}',gateStart)+2;
assert(gateStart>=0);
function setup({reduce=false,keyboard=false,hidden=false,mode}={}){
  const frames=[],animations=[],events=[],ui={allocation:'categories'};
  const groups={categories:[{key:'NASDAQ100',assetIds:[1,2]},{key:'BTC',assetIds:[3]}],holdings:[{key:'one',assetIds:[1]},{key:'two',assetIds:[2]},{key:'BTC',assetIds:[3]}]};
  let rendered='categories',queued=false;
  const node=(x,width)=>({getBoundingClientRect:()=>{events.push('read');return {x,y:0,width,height:100};},getAnimations:()=>[{cancel:()=>events.push('cancel')}],animate:(frames,options)=>{events.push('animate');animations.push({frames,options});}});
  const nodes={categories:[node(0,200),node(200,100)],holdings:[node(0,100),node(100,100),node(200,100)]};
  const ctx=vm.createContext({S:{tab:'overview'},WB_UI:ui,terminalInputKeyboard:keyboard,document:{hidden,documentElement:{dataset:{motion:mode}}},systemMotionQuery:{matches:reduce},
    root:{querySelector:s=>s.includes('aria-pressed')?{dataset:{mode:rendered}}:{focus:()=>events.push('focus')},querySelectorAll:()=>nodes[rendered]},
    wbAllocationSegments:mode=>groups[mode],saveWorkbenchPrefs:()=>events.push('save'),markPageMotion:()=>events.push('meter'),
    render:()=>{if(!queued){queued=true;frames.push(()=>{rendered=ui.allocation;queued=false;});}},requestAnimationFrame:f=>frames.push(f),
  });
  vm.runInContext(app.slice(gateStart,gateEnd)+'\n'+app.slice(start,end),ctx);
  return {ctx,animations,events,flush:()=>{while(frames.length)frames.shift()();}};
}
const normal=setup();normal.ctx.switchAllocationView('holdings');normal.flush();
assert.equal(normal.animations.length,3);
assert.equal(normal.animations[1].frames[0].transform,'translate(-50px,0px)','A member originates from its prior category');
assert(normal.events.lastIndexOf('read')<normal.events.indexOf('animate'),'Batch bounds reads before animation writes');
for(const a of normal.animations){assert.equal(a.options.duration,240);assert.deepEqual(Object.keys(a.frames[0]).sort(),['opacity','transform']);assert(!a.frames[0].transform.includes('scale'));}
normal.ctx.switchAllocationView('holdings');normal.flush();assert.equal(normal.animations.length,3,'No replay on same selection');
for(const options of [{reduce:true},{keyboard:true},{hidden:true}]){
  const test=setup(options);test.ctx.switchAllocationView('holdings');test.flush();assert.equal(test.ctx.WB_UI.allocation,'holdings');assert.equal(test.animations.length,0);
  if(options.keyboard)assert(test.events.includes('focus'));
}
const enabled=setup({reduce:true,mode:'on'});enabled.ctx.switchAllocationView('holdings');enabled.flush();assert.equal(enabled.animations.length,3,'Site setting can enable motion over the system default');
const disabled=setup({mode:'off'});disabled.ctx.switchAllocationView('holdings');disabled.flush();assert.equal(disabled.animations.length,0,'Off stops site animations even with no system restriction');
const rapid=setup();rapid.ctx.switchAllocationView('holdings');rapid.ctx.switchAllocationView('categories');rapid.flush();
assert.equal(rapid.ctx.WB_UI.allocation,'categories');assert.equal(rapid.animations.length,0,'Discard superseded frames instead of animating wrong data');
assert(css.includes('@media(hover:hover) and (pointer:fine)'));
assert(css.includes('.wb-map-tile.wb-rank-row'));
assert(!/\.wb-map[^}]*transition:\s*all/.test(css));
console.log('Allocation motion: group/member continuity, bounded transform/opacity, interruption, no refresh replay, hidden/reduced/keyboard paths and batched layout passed');
