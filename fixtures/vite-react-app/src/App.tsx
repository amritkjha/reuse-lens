import { PricingCard } from '@/components/PricingCard'
import { PlanList } from '@/features/billing/PlanList'
import { useFetch } from '@/hooks/useFetch'
import { formatDate } from '@/lib/format'

export default function App() {
  const { data } = useFetch<{ updatedAt: string }>('/api/meta')
  return (
    <main>
      <PricingCard title="Pro" price={20} />
      <PlanList />
      <footer>{data ? formatDate(new Date(data.updatedAt)) : null}</footer>
    </main>
  )
}
