import assert from 'node:assert/strict';
import { aggregateScheduledPlans } from '../public/dca-daily-chart.js';

const plan = (id, amount, extra = {}) => ({ id, amount, status: 'ACTIVE', name: `计划${id}`, next_run_at: '2026-11-03', currency: 'CNY', ...extra });

const source = [plan(1, 100), plan(2, 250), plan(3, 50, { next_run_at: '2026-11-02' })];
const snapshot = JSON.stringify(source);
const grouped = aggregateScheduledPlans(source);
assert.deepEqual(grouped.days.map(day => day.date), ['2026-11-02', '2026-11-03']);
assert.equal(grouped.groups.length, 2);
assert.equal(grouped.groups[1].amount, 350);
assert.equal(grouped.groups[1].planCount, 2);
assert.deepEqual(grouped.groups[1].plans.map(item => item.id), [1, 2]);
assert.match(grouped.groups[1].label, /2026-11-03.*350 CNY.*2 个计划.*计划1 100 CNY.*计划2 250 CNY.*未执行/);
assert.equal(JSON.stringify(source), snapshot, 'aggregation must not mutate plans');

const currencies = aggregateScheduledPlans([plan(1, 100), plan(2, 10, { currency: 'USD' }), plan(3, 20, { currency: '', asset: { currency: 'USD' } }), plan(4, 5, { currency: '' })], 'HKD');
assert.deepEqual(currencies.groups.map(group => [group.currency, group.amount]), [['CNY', 100], ['USD', 30], ['HKD', 5]]);
assert.equal(currencies.days.length, 1);

const uncertain = aggregateScheduledPlans([
  plan(1, 10, { next_run_at: '' }), plan(2, 10, { next_run_at: '未知' }),
  plan(3, null), plan(4, -1), plan(5, Infinity), plan(6, 0),
  plan(7, 100, { status: 'PAUSED' }), plan(8, 100, { status: 'PAUSED', next_run_at: '' }),
  plan(9, 10, { status: 'RUNNING', next_run_at: '', next_date: '2026-11-04' }),
  plan(10, 10, { next_run_at: '', nextDate: '2026-11-05' }),
]);
assert.equal(uncertain.activeCount, 8);
assert.equal(uncertain.scheduledCount, 2);
assert.equal(uncertain.unknownCount, 6);
assert.deepEqual(uncertain.days.map(day => day.date), ['2026-11-04', '2026-11-05']);

assert.equal(aggregateScheduledPlans([plan(1, 0.1), plan(2, '0.2')]).groups[0].amount, 0.3);
assert.equal(aggregateScheduledPlans([plan(1, 1e-7), plan(2, 2e-7)]).groups[0].amountText, '0.0000003');
assert.equal(aggregateScheduledPlans([plan(1, 10), plan(2, 20)]).groups[0].amountText, '30');
assert.equal(aggregateScheduledPlans([plan(1, 0.5), plan(2, 0.5)]).groups[0].amountText, '1');
assert.deepEqual(aggregateScheduledPlans([]), { days: [], groups: [], activeCount: 0, scheduledCount: 0, unknownCount: 0 });

// Choose five whole days after aggregation; never truncate same-day contributors.
const crowded = aggregateScheduledPlans([
  ...Array.from({ length: 8 }, (_, i) => plan(i, 10)),
  ...Array.from({ length: 5 }, (_, i) => plan(i + 8, 20, { next_run_at: `2026-11-0${i + 4}` })),
]);
assert.equal(crowded.days.slice(0, 5).length, 5);
assert.equal(crowded.days[0].groups[0].amount, 80);
assert.equal(crowded.days[0].groups[0].planCount, 8);
assert.equal(crowded.scheduledCount, 13);
console.log('dca daily chart aggregation passed');
