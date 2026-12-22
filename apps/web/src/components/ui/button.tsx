import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'
import { twMerge } from 'tailwind-merge'
import type { ComponentProps } from 'react'
const variants = cva(
  'inline-flex items-center justify-center gap-2 rounded-lg text-sm font-medium whitespace-nowrap transition disabled:opacity-50 disabled:cursor-not-allowed',
  {
    variants: {
      variant: { default: 'primary', secondary: 'secondary', ghost: 'ghost', danger: 'danger' },
      size: { default: 'h-9 px-3.5', sm: 'h-8 px-3 text-xs', icon: 'size-8' },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
)
export function Button({
  className,
  variant,
  size,
  asChild,
  ...props
}: ComponentProps<'button'> & VariantProps<typeof variants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : 'button'
  return <Comp data-slot="button" className={twMerge(variants({ variant, size }), className)} {...props} />
}
