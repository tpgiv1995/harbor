// Every plan's usage, read when somebody opens a list of plans: the island's Plans card and the table over the
// side panel's foot. The last answer outlives both, so a list opens with its numbers and a failed read leaves them
// standing. Gemini and Cursor are also kept over a restart: Claude and Codex have live meters of their own, these two
// are only known from here, and the table should open at its full height.
const STORE_KEY = 'harbor-other-plans';
const OTHERS = ['gemini', 'cursor'];

let last = null;

export const knownPlans = () => last;

// Gemini, then Cursor: the order every list of plans has after Claude and Codex.
export function otherPlans(plans) {
  return OTHERS.flatMap((provider) => (Array.isArray(plans) ? plans : []).filter((plan) => plan?.provider === provider && Array.isArray(plan.windows)));
}

export function savedOtherPlans() {
  if (last) return otherPlans(last.plans);
  try { return otherPlans(JSON.parse(localStorage.getItem(STORE_KEY))); } catch { return []; }
}

export async function readPlans({ manual = false } = {}) {
  const next = await window.harbor.usage.getPlans({ manual });
  if (!Array.isArray(next?.plans)) throw new Error('Missing usage data');
  last = next;
  try { localStorage.setItem(STORE_KEY, JSON.stringify(otherPlans(next.plans))); } catch { /* shown, only not kept */ }
  return next;
}
