// The product's names, in one place, so a rename is a one-line change.
const product = 'project-flow'

export const NAMES = {
  product,
  cli: product,
  homeFolder: `.${product}`,
  flowsFolder: `.${product}/flows`,
  envPrefix: `${product.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_`,
} as const
