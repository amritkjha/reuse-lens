/** A plan as the billing API returns it. */
export interface Plan {
  id: string
  name: string
  price: number
  currency: string
  features: string[]
}

export type PlanStatus = 'active' | 'paused' | 'cancelled' | 'expired'
