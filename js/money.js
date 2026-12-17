// Fare split between driver and Deena. payout = driver share
const round = (n) => Math.round(n * 100) / 100;
const num = (v) => Number(v) || 0;

// Returns { fare, driver, deena }, or null when the commission is not filled in
export function splitOf(b) {
  const fare = num(b.price), driver = num(b.payout);
  if (fare <= 0 || driver > fare || (!b.splitSet && driver <= 0)) return null;
  return { fare, driver, deena: round(fare - driver) };
}

// Who received the customer money: "driver", "deena" or "" (not known)
export function holderOf(b) {
  if (b.paidTo === "driver" || b.paidTo === "deena") return b.paidTo;
  return b.payMethod === "Cash" ? "driver" : "";
}

// Money still to settle for one job. null = nothing to settle
export function debtOf(b) {
  const s = splitOf(b), holder = holderOf(b);
  if (b.status !== "completed" || !b.paid || b.settled || !b.driverId || !s || !holder) return null;
  return holder === "driver" ? { toDeena: s.deena, toDriver: 0 } : { toDeena: 0, toDriver: s.driver };
}

// What is missing in a completed job, "" when complete
export function missingOf(b) {
  if (!splitOf(b)) return "Fare or commission not filled in";
  if (b.paid && !holderOf(b)) return "Who received the money is not filled in";
  return "";
}

// Add up money without rounding errors
export const sum = (list, fn) => round(list.reduce((t, x) => t + num(fn(x)), 0));
