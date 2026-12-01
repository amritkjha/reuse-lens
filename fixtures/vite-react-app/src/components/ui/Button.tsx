import { forwardRef } from 'react'
import { cn } from '@/lib/cn'

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** Visual style. */
  variant?: 'primary' | 'ghost'
  size?: 'sm' | 'md'
}

/** The base button. Use this instead of a raw button element. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ variant = 'primary', size = 'md', className, ...rest }, ref) => (
    <button ref={ref} className={cn('btn', `btn-${variant}`, `btn-${size}`, className)} {...rest} />
  ),
)
Button.displayName = 'Button'
