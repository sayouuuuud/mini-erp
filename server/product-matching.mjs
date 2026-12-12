export function normalizedText(value) {
  return String(value ?? "").normalize("NFKC").trim().toLocaleLowerCase("en").replace(/\s+/g, " ");
}
const games = new Map([
  ["pubg mobile", "pubg mobile"], ["pubg", "pubg mobile"], ["ببجي موبايل", "pubg mobile"],
  ["free fire", "free fire"], ["garena free fire", "free fire"], ["فري فاير", "free fire"],
]);
const services = new Map([["topup", "topup"], ["topups", "topup"], ["direct top-up", "topup"],
  ["giftcards", "giftcard"], ["giftcard", "giftcard"]]);
export function matchDimensions(product) {
  const game = normalizedText(product.game);
  const variant = normalizedText(product.variant)
    .replace(/[٠-٩]/g, digit => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .replace(/([0-9])(?=[a-z])/g, "$1 ")
    .replace(/\bdiamonds\b/g, "diamond")
    .replace(/\bcoins\b/g, "coin")
    .replace(/\bmonths\b/g, "month")
    .replace(/\bdays\b/g, "day")
    .replace(/^(\d+)\s*(?:شهر|شهور|أشهر)$/, "$1 month")
    .replace(/^(\d+)\s*(?:يوم|أيام)$/, "$1 day")
    .replace(/^(\d+)\s*(?:ماسة|ماس|جواهر)$/, "$1 diamond");
  const region = normalizedText(product.region);
  const service = normalizedText(product.serviceType);
  return [games.get(game) || game, variant, region, services.get(service) || service];
}
