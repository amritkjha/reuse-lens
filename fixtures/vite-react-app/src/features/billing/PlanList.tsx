import { useState } from 'react'
import { PricingCard } from '@/components/PricingCard'
import { useDebounce } from '@/hooks/useDebounce'

const PLANS = [
  { name: 'Starter', price: 0 },
  { name: 'Team', price: 49 },
]

function PlanRow(props: { name: string; price: number }) {
  return (
    <li>
      {props.name}: {props.price}
    </li>
  )
}

export function PlanList() {
  const [query, setQuery] = useState('')
  const debounced = useDebounce(query, 300)
  const visible = PLANS.filter((p) => p.name.toLowerCase().includes(debounced.toLowerCase()))
  return (
    <div>
      <input value={query} onChange={(e) => setQuery(e.target.value)} />
      <ul>
        {visible.map((p) => (
          <PlanRow key={p.name} name={p.name} price={p.price} />
        ))}
      </ul>
      <PricingCard title="Enterprise" price={99} variant="compact" />
    </div>
  )
}
