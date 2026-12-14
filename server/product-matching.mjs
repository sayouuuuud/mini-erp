export function normalizedText(value) {
  return String(value ?? "").normalize("NFKC").trim().toLocaleLowerCase("en").replace(/\s+/g, " ");
}
const games = new Map([
  ["pubg mobile", "pubg mobile"], ["pubg", "pubg mobile"], ["pubg mobile uc", "pubg mobile"], ["ببجي موبايل", "pubg mobile"], ["ببجي", "pubg mobile"],
  ["free fire", "free fire"], ["garena free fire", "free fire"], ["free fire diamonds", "free fire"], ["فري فاير", "free fire"],
  ["valorant", "valorant"], ["valorant points", "valorant"], ["فالورانت", "valorant"],
  ["mobile legends", "mobile legends"], ["mobile legends bang bang", "mobile legends"], ["mlbb", "mobile legends"], ["موبايل ليجند", "mobile legends"],
  ["roblox", "roblox"], ["روبلكس", "roblox"],
  ["call of duty mobile", "call of duty mobile"], ["cod mobile", "call of duty mobile"], ["codm", "call of duty mobile"], ["كول اوف ديوتي", "call of duty mobile"],
  ["genshin impact", "genshin impact"], ["قنشن إمباكت", "genshin impact"], ["قنشن امباكت", "genshin impact"],
  ["brawl stars", "brawl stars"], ["براول ستارز", "brawl stars"],
  ["steam", "steam"], ["ستيم", "steam"],
  ["playstation", "playstation"], ["psn", "playstation"], ["بلايستيشن", "playstation"],
  ["xbox", "xbox"], ["اكس بوكس", "xbox"],
  ["google play", "google play"], ["جوجل بلاي", "google play"],
  ["itunes", "itunes"], ["apple", "itunes"], ["app store", "itunes"], ["ايتونز", "itunes"],
]);
const services = new Map([["topup", "topup"], ["topups", "topup"], ["direct top-up", "topup"],
  ["giftcards", "giftcard"], ["giftcard", "giftcard"], ["voucher", "voucher"], ["vouchers", "voucher"],
  ["gamekey", "gamekey"], ["gamekeys", "gamekey"]]);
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
    .replace(/^(\d+)\s*(?:ماسة|ماس|جواهر)$/, "$1 diamond")
    .replace(/^(\d+)\s*(?:شدة|شدات)$/, "$1 uc")
    .replace(/^(\d+)\s*(?:عملة|عملات)$/, "$1 coin");
  const region = normalizedText(product.region);
  const service = normalizedText(product.serviceType);
  return [games.get(game) || game, variant, region, services.get(service) || service];
}
