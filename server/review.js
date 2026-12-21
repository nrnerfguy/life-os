// Weekly review math. Days run Monday to Sunday. Only days up to today are
// passed in, so the average never counts days that have not happened yet.
import { shiftDate } from './habits.js';

export function summarizeWeek({ weekStart, today, total, days }) {
  const weekEnd = shiftDate(weekStart, 6);
  const daysElapsed =
    Math.round((Date.parse(today) - Date.parse(weekStart)) / 86400000) + 1;
  const count = days.length || 1;
  let totalPct = 0;
  let perfectDays = 0;
  let workouts = 0;
  for (const day of days) {
    totalPct += total > 0 ? Math.round((day.done / total) * 100) : 0;
    if (total > 0 && day.done === total) perfectDays += 1;
    if (day.workout) workouts += 1;
  }
  return {
    weekEnd,
    daysElapsed,
    average: Math.round(totalPct / count),
    perfectDays,
    workouts,
  };
}
