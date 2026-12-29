// Pay-period maths on 'YYYY-MM-DD' strings (no time zones involved).
const DAY = 864e5;
const ms = (d) => Date.parse(d + 'T00:00:00Z');
export const addDays = (d, n) => new Date(ms(d) + n * DAY).toISOString().slice(0, 10);
const diff = (a, b) => Math.round((ms(b) - ms(a)) / DAY);
const monthEnd = (d) => new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7), 0)).toISOString().slice(0, 10);
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

const maxDay = (a, b) => (a > b ? a : b);
export const nextStart = (w) => (w.last_end ? maxDay(w.start_date, addDays(w.last_end, 1)) : w.start_date);

function periodEnd(w, start) {
  if (w.cycle === 'monthly') return monthEnd(start);
  return addDays(start, (w.payday - new Date(ms(start)).getUTCDay() + 7) % 7);
}
// A period that began part-way is paid by the day.
export function salaryFor(w, start, end) {
  const full = w.cycle === 'monthly' ? +monthEnd(end).slice(8) : 7;
  const days = diff(start, end) + 1;
  return { amount: days >= full ? w.salary : round2((w.salary * days) / full), days, full };
}
// Every payday not yet added, up to and including `until`.
export function duePeriods(w, until) {
  const out = [];
  if (!(w.salary > 0) || !w.active) return out;
  let start = nextStart(w);
  while (out.length < 500) {
    const end = periodEnd(w, start);
    if (end > until) break;
    out.push({ start, end, ...salaryFor(w, start, end) });
    start = addDays(end, 1);
  }
  return out;
}
