import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';import {renderWalletBrief} from '../public/wallet-brief.js';import {economicComparison} from '../public/index-radar.js';
const brief=renderWalletBrief({daily:[{date:'2026-11-01',income:100,expense:25},{date:'2026-11-02',income:0,expense:10}],summary:{income:100,expense:35,net:65}});
assert.match(readFileSync(new URL("../public/app.js",import.meta.url),"utf8"),/data-tab="wallet">查看账单<\/button>/);assert.match(brief,/收入 \/ 支出金额占比/);assert.doesNotMatch(brief,/NaN|Infinity/);assert.match(renderWalletBrief({daily:[],summary:{}}),/本月还没有日常账单/);
const event={title:'美国PPI',forecast:'0.3%',actual:'-0.2%',previous:'0%'};
const chart=economicComparison(event);assert.match(chart,/预期、公布和前值对比/);assert.match(chart,/-0.2%/);assert.match(chart,/0%/);assert.doesNotMatch(chart,/NaN|Infinity|width="-/);
assert.equal(economicComparison({...event,actual:'120K'}),'','No percent/count comparison');assert.equal(economicComparison({title:'Rate',forecast:'3%-4%',actual:null,previous:null}),'');assert.match(economicComparison({title:'就业',forecast:'150K',actual:'0.2M',previous:'120,000'}),/0.2M/);assert.match(economicComparison({title:'CPI',forecast:'2%',actual:null,previous:'1%'}),/待公布/);
console.log('Home bills/events: bounded chart, wallet navigation, compatible units, negative/zero/missing data passed');
