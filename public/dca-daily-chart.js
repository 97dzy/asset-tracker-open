// Display-only aggregation of each running plan's next scheduled contribution.
// Currency lanes remain independent: these totals never perform FX conversion.
export function aggregateScheduledPlans(plans, baseCurrency = 'CNY') {
  const active = plans.filter(plan => plan.status === 'ACTIVE' || plan.status === 'RUNNING');
  const byDay = new Map();
  let scheduledCount = 0;
  for (const plan of active) {
    const date = String(plan.next_run_at || plan.next_date || plan.nextDate || '').slice(0, 10);
    const amount = Number(plan.amount);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || plan.amount == null || !Number.isFinite(amount) || amount <= 0) continue;
    const currency = plan.currency || plan.asset?.currency || baseCurrency;
    if (!byDay.has(date)) byDay.set(date, new Map());
    const currencies = byDay.get(date);
    if (!currencies.has(currency)) currencies.set(currency, []);
    currencies.get(currency).push({ id: plan.id, name: plan.name || plan.asset?.name || '定投计划', amount, currency });
    scheduledCount++;
  }
  const days = [...byDay].sort(([a], [b]) => a.localeCompare(b)).map(([date, currencies]) => ({
    date,
    groups: [...currencies].map(([currency, contributions]) => {
      const amountText = sumDecimal(contributions.map(plan => plan.amount));
      const planCount = contributions.length;
      return {
        date, trade_date: date, currency, amount: Number(amountText), amountText,
        name: `${planCount} 个计划合计`, planCount, plans: contributions,
        label: `${date} · 当日定投合计 ${amountText} ${currency} · ${planCount} 个计划 · ${contributions.map(plan => `${plan.name} ${plan.amount} ${currency}`).join('；')} · 未执行`,
      };
    }),
  }));
  return { days, groups: days.flatMap(day => day.groups), activeCount: active.length, scheduledCount, unknownCount: active.length - scheduledCount };
}

// Add decimal contributions without exposing binary rounding noise (0.1 + 0.2).
function sumDecimal(amounts) {
  const parts = amounts.map(amount => {
    const [mantissa, exponent = '0'] = String(amount).toLowerCase().split('e');
    const [integer, fraction = ''] = mantissa.split('.');
    const scale = fraction.length - Number(exponent);
    return { units: BigInt(integer + fraction), scale };
  });
  const scale = Math.max(0, ...parts.map(part => part.scale));
  const units = parts.reduce((sum, part) => sum + part.units * 10n ** BigInt(scale - part.scale), 0n);
  if (!scale) return String(units);
  const digits = String(units).padStart(scale + 1, '0');
  return `${digits.slice(0, -scale)}.${digits.slice(-scale)}`.replace(/\.?0+$/, '');
}
