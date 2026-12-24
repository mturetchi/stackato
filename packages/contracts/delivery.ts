export function canOfferPush(text: string) {
  return !/\b(?:no|never|without|avoid|skip|only|nu|fara|doar|local|do not|don['’]?t)\b/i.test(
    text.normalize('NFD').replace(/\p{M}/gu, ''),
  )
}
