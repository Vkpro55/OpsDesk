export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('')
