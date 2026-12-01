import type { Plan } from '@/types/plan'

/** Loads every plan on offer. */
export async function getPlans(): Promise<Plan[]> {
  const res = await fetch('/api/plans')
  if (!res.ok) throw new Error('Failed to load plans')
  return res.json()
}
