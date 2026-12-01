import { memo, type ReactNode } from 'react'

type CardProps = {
  title: string
  children?: ReactNode
  footer?: ReactNode
}

export const Card = memo(function Card({ title, children, footer }: CardProps) {
  return (
    <section className="card">
      <h3>{title}</h3>
      <div className="card-body">{children}</div>
      {footer ? <div className="card-footer">{footer}</div> : null}
    </section>
  )
})
