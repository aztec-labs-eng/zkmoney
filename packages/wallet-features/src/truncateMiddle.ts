/** Ellipsize the middle of a string, keeping `maxLength` visible characters overall. */
export const truncateMiddle = (str: string, maxLength = 20) => {
  if (str.length <= maxLength) return str
  const charsToShow = maxLength - 3
  return `${str.slice(0, Math.ceil(charsToShow / 2))}...${str.slice(-Math.floor(charsToShow / 2))}`
}
