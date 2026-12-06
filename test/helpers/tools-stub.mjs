export function defineTool(options) {
  const properties = Object.fromEntries(Object.entries(options.parameters).map(([name, spec]) => [
    name,
    { ...spec },
  ]))
  return {
    ...options,
    parameters: { type: 'object', properties },
  }
}
