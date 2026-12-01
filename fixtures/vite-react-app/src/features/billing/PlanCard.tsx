import { Badge } from '@/components/Badge'
import { Button, Card } from '@/components/ui'
import { formatCurrency } from '@/lib/format'

interface PlanCardProps {
  planName: string
  amount: number
  compact?: boolean
  onChoose?: () => void
}

/** An agent's rebuild of PricingCard, kept here as a fixture for the matcher. */
export function PlanCard({ planName, amount, compact, onChoose }: PlanCardProps) {
  return (
    <Card title={planName} footer={<Button onClick={onChoose}>Choose plan</Button>}>
      {compact ? null : <Badge>Popular</Badge>}
      <p className={`price price-${compact ? 'compact' : 'default'}`}>{formatCurrency(amount)}</p>
    </Card>
  )
}
