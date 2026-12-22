// Time an objective has left. Only time an agent actually spends working counts:
// waiting for the user's review or decision never uses up the budget.
export function timeLeft(c, now = Date.now()) {
  const current = c.since == null ? 0 : Math.max(0, now - c.since);
  return Math.max(0, c.limits.minutes * 60000 - c.spent - current);
}
