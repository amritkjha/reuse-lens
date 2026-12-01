import { Button, Card } from '@/components/ui'
import { formatCurrency } from '@/lib/format'

interface PricingCardProps {
  title: string
  price: number
  variant?: 'default' | 'compact'
  onSelect?: () => void
}

export function PricingCard({ title, price, variant = 'default', onSelect }: PricingCardProps) {
  return (
    <Card title={title} footer={<Button onClick={onSelect}>Choose</Button>}>
      <p className={`price price-${variant}`}>{formatCurrency(price)}</p>
    </Card>
  )
}
