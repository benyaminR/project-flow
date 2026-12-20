// The product's names, in one place, so a rename is a one-line change.
const product = 'project-flow'

export const NAMES = {
  product,
  cli: product,
  runHome: `.${product}`,
  flowsDir: `.${product}/flows`,
  envPrefix: 'PROJECT_FLOW_',
} as const
