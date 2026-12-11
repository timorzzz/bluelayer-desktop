// Subscription names are Mihomo API identifiers. Strip decoration only for matching.
const groupTitle = (name: string) => name.trim().replace(/^[\p{S}\p{M}\p{P}\p{Cf}\s]+/u, '')
const overseasTitle = '国外流量'
const overseasLabel = '🔰国外流量'

export const formatHomeGroupName = (name: string, groups: { name: string }[]) =>
  name.trim() === overseasTitle && !groups.some(group => group.name.trim() === overseasLabel)
    ? overseasLabel
    : name

export function chooseSmartRouteGroup<T extends { name: string }>(
  groups: T[],
  manualName: string | null,
  legacyName: string | null,
): T | undefined {
  const manual = groups.find(group => group.name === manualName)
  if (manual) return manual

  const overseas = groups.find(group => group.name === overseasLabel)
    ?? groups.find(group => groupTitle(group.name) === overseasTitle)
  const legacy = !manualName && groups.find(group => group.name === legacyName)
  // beta.3 stored its automatic catch-all choice under the same key as manual picks.
  if (legacy && (!overseas || groupTitle(legacy.name) !== '其他流量')) return legacy
  return overseas ?? groups[0]
}
