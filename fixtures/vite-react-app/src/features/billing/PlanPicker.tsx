import { useEffect, useState } from 'react'

/** An agent's rebuild: re-declares Plan and fetches /api/plans itself. Kept as a fixture. */
interface BillingPlan {
  id: string
  name: string
  price: number
  currency: string
  features: string[]
}

export function PlanPicker({ onPick }: { onPick: (plan: BillingPlan) => void }) {
  const [plans, setPlans] = useState<BillingPlan[]>([])
  useEffect(() => {
    fetch('/api/plans')
      .then((res) => res.json())
      .then(setPlans)
  }, [])
  return (
    <ul>
      {plans.map((plan) => (
        <li key={plan.id}>
          <button type="button" onClick={() => onPick(plan)}>
            {plan.name}
          </button>
        </li>
      ))}
    </ul>
  )
}
